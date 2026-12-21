import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

function handler(path, auth, admin = false) {
  const src = readFileSync(new URL('../app/api/' + path + '/route.ts', import.meta.url), 'utf8');
  const js = stripTypeScriptTypes(src.replace(/^import .*$/gm,'').replace('export async','async'));
  const tables = {
    customers: [{ id:'a', statement_token:'own' }, { id:'b', statement_token:'other' }],
    orders: [
      { id:'1', customer_id:'a', status:'delivered', total_price:80 },
      { id:'2', customer_id:'a', status:'pending', total_price:125 },
      { id:'3', customer_id:'b', status:'delivered', total_price:99 }
    ],
    order_payments: [{id:'p',customer_id:'a',amount:50}]
  };
  const db = { from(table) {
    return {
      data: tables[table],
      select(){ return this }, order(){ return this }, or(){ return this },
      eq(k,v){ this.data = this.data.filter(r=>r[k]===v); return this },
      maybeSingle(){return {data:this.data[0]}}
    };
  }};
  class Response {
    constructor(body, {status=200}={}) {this.status=status;this.body=body}
    static json(body,opts){return new Response(body,opts)}
  }
  return Function('NextResponse','supabaseAdmin','checkAdminAuth','verifyCustomerSession',js+';return GET')(
    Response,db,()=>({isAdmin:admin}),()=>auth);
}
const statement = 'statement/[token]', invoice = 'store/invoice/[id]';
const owner = {customerId:'a',isAllowed:true,showPrices:false};
test('hidden catalog permits own delivered statement and credits payments',async()=>{
  const get=handler(statement,owner);
  const {body}=await get({}, {params:{token:'own'}});
  assert.equal(body.summary.total_remaining_debt,30);
  assert.deepEqual(body.orders.map(o=>o.id),['1']);
  assert.equal((await get({}, {params:{token:'other'}})).status,404);
});
test('statement requires an approved session bound to an account',async()=>{
  for (const auth of [{isAllowed:true},{status:'pending'},{status:'blocked'},{status:'suspended'},{}]) {
    assert.equal((await handler(statement,auth)({}, {params:{token:'own'}})).status,403);
  }
});
test('invoice access is owner scoped and hides outstanding quotes',async()=>{
  const get=handler(invoice,owner);
  for(const [id,expected] of [['1',200],['2',404],['3',404]]) {
    assert.equal((await get({}, {params:{id}})).status,expected);
  }
  assert.equal((await handler(invoice,{},true)({}, {params:{id:'3'}})).status,200);
  assert.equal((await handler(invoice,{...owner,showPrices:true})({}, {params:{id:'2'}})).status,200);
});
