import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const productId = '00000000-0000-4000-8000-000000000007';
function fixture() {
  const tables = {
    customers: [{ id: 'a', name: 'Market', statement_token: 'sa' },
      { id: 'b', name: 'Other', statement_token: 'sb' }],
    products: [{id: productId, name: 'Food', price: 12}],
    orders: [], order_items: [], order_payments: [], settings: []
  };
  const db = { from(table) {
    return {
      data: tables[table],
      select(){return this}, order(){return this}, not(){return this}, in(){return this},
      eq(k,v){this.data=this.data.filter(row=>row[k]===v);return this},
      insert(values){
        this.data=[values].flat().map(row=>({id:String(tables[table].length+1),...row}));
        tables[table].push(...this.data);
        return this;
      },
      update(patch){this.patch=patch;return this},
      then(resolve){
        if(this.patch) this.data.forEach(row=>Object.assign(row,this.patch));
        resolve({data:this.data});
      },
      single(){return {data:this.data[0]}}
    };
  }};
  function run(path,method='POST',body={},admin=true) {
    const src=readFileSync(new URL('../app/api/'+path+'/route.ts',import.meta.url),'utf8');
    const code=stripTypeScriptTypes(src.replace(/^import .*$/gm,'').replaceAll('export async','async'));
    const handler=Function('NextResponse','supabaseAdmin','checkAdminAuth','verifyCustomerSession',
      'isOfferActive','customerLink',code+';return '+method)(
      {json:(data,opts)=>({status:opts?.status??200,...data})},db,()=>({isAdmin:admin}),
      ()=>({isAllowed:true,customerId:'a',customerName:'Market',showPrices:false}),()=>false,()=>'/test');
    return handler({url:'https://example.test/',json:async()=>body});
  }
  return {tables,run};
}

test('checkout leaves a priced order unassigned until explicit admin confirmation',async()=>{
  const {tables,run}=fixture();
  const receipt=await run('store/checkout','POST',{customerName:'Market',customer_id:'a',
    cart:[{id:productId,quantity:2,price:1}]});
  assert.equal(receipt.success,true);
  assert.equal(tables.orders[0].customer_id,null);
  assert.equal(tables.orders[0].total_price,24);
  assert.equal(tables.order_items[0].price_at_purchase,12);
  assert.ok(!decodeURIComponent(receipt.whatsappUrl).includes('24.00 TL'));
  const ledger=()=>run('admin/ledger','GET');
  const before=await ledger();
  assert.equal(before.unassigned_orders.length,1);
  assert.equal(before.summary.grand_total_invoices,0);
  const link={orderId:receipt.orderId,customerId:'b'};
  const assign='admin/orders/assign-customer';
  assert.equal((await run(assign,'POST',link,false)).status,401);
  assert.equal((await run('admin/payments','POST',{...link,amount:4})).status,409);
  assert.equal(tables.order_payments.length,0);
  assert.equal((await run(assign,'POST',link)).success,true);
  const after=await ledger();
  assert.equal(after.unassigned_orders.length,0);
  assert.deepEqual(after.customers.map(c=>c.total_invoices_amount),[0,24]);
  assert.equal(tables.orders.length,1);
  assert.equal(tables.orders[0].status,'pending');
});

test('display names cannot attribute historical payments or override explicit links',async()=>{
  const {tables,run}=fixture();
  tables.orders.push({id:'old',customer_id:'b',customer_name:'Market',total_price:20},
    {id:'new',customer_id:null,customer_name:'Market',total_price:25});
  tables.order_payments.push({order_id:'new',amount:7},{order_id:'old',amount:5});
  const ledger=await run('admin/ledger','GET');
  assert.deepEqual(ledger.customers.map(c=>c.total_remaining_debt),[0,15]);
  assert.equal(ledger.unassigned_orders[0].id,'new');
  assert.equal((await run('admin/payments','GET',{},false)).status,401);
});
