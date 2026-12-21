'use client';
import { adminFetch } from '@/lib/auth/adminFetch';

import React, { useEffect, useState, useRef } from 'react';
import { GripVertical, ChevronUp, ChevronDown } from 'lucide-react';
import { deliveryDay, moveStop, groupStops } from '@/lib/deliveryRoute';

export function useDeliveryRoute() {
  const [ids, setIds] = useState<string[]>([]);
  const [day, setDay] = useState('');
  const [state, setState] = useState<'loading'|'ready'|'saving'|'saved'|'offline'|'conflict'>('loading');
  const version = useRef<string|null>(null);
  const generation = useRef(0);
  const dirty = useRef(false);
  const refresh = useRef<(discard:boolean)=>Promise<void>>(async () => {});
  function cache(date: string, ids: string[], pending: boolean) {
    try {
      localStorage.setItem('delivery:' + date, JSON.stringify({ids, pending, version: version.current}));
    } catch { /* Keep the in-memory copy. */ }
  }
  useEffect(() => {
    let current = '';
    async function load(discard = false) {
      const next = deliveryDay();
      const changed = current !== next;
      if (!changed && dirty.current && !discard) return;
      const request = ++generation.current;
      if (changed) {
        current = next;
        setDay(next);
        setState('loading');
        setIds([]);
        version.current = null;
        dirty.current = false;
        try {
          const cached = JSON.parse(localStorage.getItem('delivery:' + next) || 'null');
          if (Array.isArray(cached?.ids)) {
            setIds(cached.ids);
            version.current = cached.version ?? null;
            if (cached.pending) {
              dirty.current = true;
              setState('offline');
              return;
            }
          }
        } catch { /* no cache */ }
      }
      try {
        const response = await adminFetch('/api/admin/delivery-route', {signal: AbortSignal.timeout(12000)});
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (request !== generation.current) return;
        if (data.day !== next || !Array.isArray(data.ids)) throw new Error();
        dirty.current = false;
        version.current = data.version;
        cache(next,data.ids,false);
        setIds(data.ids);
        setState('ready');
      } catch {
        if (request === generation.current) setState('offline');
      }
    }
    refresh.current = load;
    const poll = () => { void load(); };
    poll();
    const timer = setInterval(poll, 30000);
    window.addEventListener('focus',poll);
    return () => { generation.current++; clearInterval(timer); window.removeEventListener('focus',poll); };
  }, []);

  async function save(next: string[]) {
    if (day !== deliveryDay() || state === 'loading' || state === 'saving') return;
    const request = ++generation.current;
    dirty.current = true;
    setIds(next);
    cache(day,next,true);
    setState('saving');
    try {
      const response = await adminFetch('/api/admin/delivery-route', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ day, ids: next, version: version.current })
      });
      if (request !== generation.current) return;
      if (response.status === 409) { setState('conflict'); return; }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (request !== generation.current || day !== deliveryDay()) return;
      version.current = data.version;
      dirty.current = false;
      cache(day,next,false);
      setState('saved');
    } catch {
      if (request === generation.current) setState('offline');
    }
  }
  return { ids, save, state, reload: () => refresh.current(true) };
}

export function DeliveryStops({ stops, route }: {
  stops: { id: string; customer_name: string }[];
  route: ReturnType<typeof useDeliveryRoute>;
}) {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    try { setCollapsed(localStorage.getItem('delivery:collapsed') === '1'); } catch { /* optional preference */ }
  }, []);
  function toggle() {
    try { localStorage.setItem('delivery:collapsed', collapsed ? '0' : '1'); } catch { /* memory only */ }
    setCollapsed(!collapsed);
  }
  const [drag, setDrag] = useState<{from: number; to: number} | null>(null);
  const busy = route.state === 'loading' || route.state === 'saving';
  const groups = groupStops(stops);
  const ids = groups.flat().map(s => String(s.id));
  function move(from: number, to: number) {
    const indexes = groups.map((_,i) => String(i));
    const next = moveStop(indexes, from, to);
    if (indexes !== next) void route.save(next.flatMap(i => groups[Number(i)].map(s => String(s.id))));
  }
  return <section className="rounded-2xl border border-teal-200 bg-teal-50 p-3 text-sm">
    <h3><button type="button" onClick={toggle} aria-expanded={!collapsed} aria-controls="delivery-stops"
      className="flex w-full items-center justify-between min-h-11 font-bold text-teal-950">
      ترتيب التوصيل اليوم ({groups.length})
      {collapsed ? <ChevronDown size={20}/> : <ChevronUp size={20}/>}
    </button></h3>
    <div id="delivery-stops" hidden={collapsed}>
    <p className="mb-2 text-xs text-teal-900">اسحب من المقبض أو استخدم السهمين. أول زبون بالأعلى، ويتبع التجميع والطباعة نفس الترتيب.</p>
    {groups.map(([stop], index) => <div key={stop.id} data-stop={index}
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
      <span className="flex-1">{stop.customer_name}{groups[index].length > 1 && ' (' + groups[index].length + ' فواتير)'}</span>
      <button type="button" className="p-2 disabled:opacity-25" disabled={busy || !index}
        aria-label={'تقديم ' + stop.customer_name} onClick={() => move(index,index-1)}><ChevronUp size={20}/></button>
      <button type="button" className="p-2 disabled:opacity-25" disabled={busy || index === groups.length-1}
        aria-label={'تأخير ' + stop.customer_name} onClick={() => move(index,index+1)}><ChevronDown size={20}/></button>
    </div>)}
    </div>
    <div role="status" className="text-xs mt-2">
      {route.state === 'loading' && 'جارٍ تحميل الترتيب…'}
      {route.state === 'saving' && 'جارٍ الحفظ…'}
      {route.state === 'saved' && 'تم حفظ ترتيب اليوم'}
      {route.state === 'offline' && <span className="text-amber-900">تعذّرت المزامنة مع الخادم. راجع الترتيب قبل الحفظ. </span>}
      {route.state === 'conflict' && <span>تغيّر الترتيب على جهاز آخر. النسخة المحلية محفوظة. </span>}
      {(route.state === 'offline' || route.state === 'conflict') && <button type="button" className="underline mx-2"
        onClick={() => { if (confirm('استبدال الترتيب المحلي بنسخة الخادم؟')) void route.reload(); }}>تحميل نسخة الخادم</button>}
      {!busy && !collapsed && <button type="button" className="underline font-bold" onClick={() => route.save(ids)}>حفظ الترتيب الحالي</button>}
    </div>
  </section>;
}
