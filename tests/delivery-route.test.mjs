import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryDay, moveStop, routeSummary, sequence } from '../lib/deliveryRoute.ts';
const order = (id, status = 'pending') => ({ id, customer_name: id, status,
  order_items: [{product_id: id}, {product_id:'shared'}] });
test('daily reset uses Istanbul midnight', () => {
  assert.equal(deliveryDay(new Date('2026-12-15T21:00:00Z')), '2026-12-16');
  assert.equal(deliveryDay(new Date('2026-12-15T20:59:59Z')), '2026-12-15');
});
test('reorder, append new stops and omit inactive invoices', () => {
  const ids = moveStop(['a','b','c'],2,0);
  const active = sequence([order('d'),order('a'),order('b','postponed'),order('c'),order('e','delivered')],ids);
  assert.deepEqual(active.map(o=>o.id),['c','a','d']);
  assert.deepEqual(moveStop(ids,0,2),['a','b','c']);
});
test('shared products keep totals, breakdown follows stops', () => {
  const items = ['a','shared','b'].map(routeKey=>({routeKey,totalQty:5,customerBreakdown:
    [{customerName:'a',quantity:4},{customerName:'b',quantity:1}]}));
  const sorted = routeSummary(items,[order('b'),order('a')]);
  assert.deepEqual(sorted.map(i=>i.routeKey),['b','shared','a']);
  assert.equal(sorted[1].totalQty,5);
  assert.equal(sorted[1].customerBreakdown[0].customerName,'b');
  assert.equal(items[1].customerBreakdown[0].customerName,'a');
});
test('invoices remain separate and adjacent by customer ID, including new orders', () => {
  const invoices = ['a','b','c','d'].map((id,i)=>({...order(id), customer_name:'same',
    customer_id:['1','2','1','3'][i], total_price:10+i}));
  const original=structuredClone(invoices);
  const sorted=sequence(invoices,['a','b']);
  assert.deepEqual(sorted.map(o=>o.id),['a','c','b','d']);
  assert.deepEqual(sorted.map(o=>o.total_price),[10,12,11,13]);
  assert.deepEqual(invoices,original);
});
test('postponed invoice returns to its saved position and delivered one leaves',()=>{
  const saved=['b','a'];
  for(const [status,expected] of [['postponed',['a']],['pending',['b','a']],['delivered',['a']]]) {
    assert.deepEqual(sequence([order('a'),order('b',status)],saved).map(x=>x.id),expected);
  }
});
