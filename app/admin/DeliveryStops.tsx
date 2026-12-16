'use client';

import React, { useEffect, useState } from 'react';
import { GripVertical, ChevronUp, ChevronDown } from 'lucide-react';
import { deliveryDay, moveStop } from '@/lib/deliveryRoute';

export function useDeliveryRoute() {
  const [ids, setIds] = useState<string[]>([]);
  const [day, setDay] = useState('');
  const [state, setState] = useState<'loading'|'ready'|'saving'|'saved'|'offline'>('loading');
  useEffect(() => {
    let disposed = false;
    let current = '';
    async function load() {
      const next = deliveryDay();
      if (current === next) return;
      current = next;
      setDay(next);
      setState('loading');
      setIds([]);
      try {
        const response = await fetch('/api/admin/delivery-route', { cache: 'no-store' });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (disposed || current !== next) return;
        if (data.day !== next || !Array.isArray(data.ids)) throw new Error();
        setIds(data.ids);
        setState('ready');
      } catch {
        if (disposed || current !== next) return;
        try {
          const cached = JSON.parse(localStorage.getItem('delivery:' + next) || '[]');
          if (Array.isArray(cached)) setIds(cached);
        } catch { /* Storage unavailable */ }
        setState('offline');
      }
    }
    void load();
    const timer = setInterval(load, 30000);
    return () => { disposed = true; clearInterval(timer); };
  }, []);

  async function save(next: string[]) {
    if (day !== deliveryDay() || state === 'loading' || state === 'saving') return;
    setIds(next);
    setState('saving');
    try {
      const response = await fetch('/api/admin/delivery-route', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ day, ids: next })
      });
      if (!response.ok) throw new Error();
      if (day === deliveryDay()) setState('saved');
    } catch {
      if (day === deliveryDay()) setState('offline');
    }
    try { localStorage.setItem('delivery:' + day, JSON.stringify(next)); } catch { /* Best effort */ }
  }
  return { ids, save, state };
}

export function DeliveryStops({ stops, route }: {
  stops: { id: string; customer_name: string }[];
  route: ReturnType<typeof useDeliveryRoute>;
}) {
  const [drag, setDrag] = useState<{from: number; to: number} | null>(null);
  const busy = route.state === 'loading' || route.state === 'saving';
  const ids = stops.map(s => String(s.id));
  function move(from: number, to: number) {
    const next = moveStop(ids, from, to);
    if (ids !== next) void route.save(next);
  }
  return <section className="rounded-2xl border border-teal-200 bg-teal-50 p-3 text-sm">
    <h3 className="font-bold text-teal-950">ترتيب التوصيل اليوم</h3>
    <p className="mb-2 text-xs text-teal-900">اسحب من المقبض أو استخدم السهمين. أول زبون بالأعلى، ويتبع التجميع والطباعة نفس الترتيب.</p>
    {stops.map((stop, index) => <div key={stop.id} data-stop={index}
      className={'flex items-center gap-2 rounded-xl mb-1 p-1 border ' +
        (drag?.to === index ? 'border-teal-600 bg-teal-100' : 'border-transparent bg-white')}>
      <button type="button" disabled={busy} aria-label={'سحب ' + stop.customer_name}
        className="touch-none select-none cursor-grab p-2 text-teal-800"
        onPointerDown={e => {
          if (!e.isPrimary || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag({from: index, to: index});
        }}
        onPointerMove={e => {
          if (!drag || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          if (e.clientY < 75 || e.clientY > window.innerHeight - 65)
            window.scrollBy(0, e.clientY < 75 ? -14 : 14);
          const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-stop]');
          if (row) setDrag({...drag, to: Number(row.dataset.stop)});
        }}
        onPointerUp={() => { if (drag) move(drag.from, drag.to); setDrag(null); }}
        onLostPointerCapture={() => setDrag(null)}
        onPointerCancel={() => setDrag(null)}><GripVertical size={20}/></button>
      <strong className="text-teal-800">{index + 1}</strong>
      <span className="flex-1">{stop.customer_name}</span>
      <button type="button" className="p-2 disabled:opacity-25" disabled={busy || !index}
        aria-label={'تقديم ' + stop.customer_name} onClick={() => move(index,index-1)}><ChevronUp size={20}/></button>
      <button type="button" className="p-2 disabled:opacity-25" disabled={busy || index === stops.length-1}
        aria-label={'تأخير ' + stop.customer_name} onClick={() => move(index,index+1)}><ChevronDown size={20}/></button>
    </div>)}
    <div role="status" className="text-xs mt-2">
      {route.state === 'loading' && 'جارٍ تحميل الترتيب…'}
      {route.state === 'saving' && 'جارٍ الحفظ…'}
      {route.state === 'saved' && 'تم حفظ ترتيب اليوم'}
      {route.state === 'offline' && <span className="text-amber-900">تعذّرت المزامنة مع الخادم. راجع الترتيب قبل الحفظ. </span>}
      {!busy && <button type="button" className="underline font-bold" onClick={() => route.save(ids)}>حفظ الترتيب الحالي</button>}
    </div>
  </section>;
}
