import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// Run the actual handler with isolated in-memory Next and Supabase adapters.
const source = readFileSync(new URL('../app/api/access/verify-link/route.ts',import.meta.url),'utf8');
const code = stripTypeScriptTypes(source.replace(/^import .*$/gm,'').replace('export async','async'));
const response = {json: (data,opts) => ({...data,code:opts?.status ?? 200,cookies:{set(){},delete(){}}})};
async function check({status='active',session, pending, expired=false, suspended=false, revoked=false, linkExpired=false, requestApproval=true, cookies=true}={}) {
  const customer = {id:'a',status:suspended?'suspended':'active'};
  const db = {rpc:()=>({data:true}),from(table) {
    const eq = {};
    return {
      select(){return this},eq(k,v){eq[k]=v;return this},update(){return this},
      insert(data){this.data=data;return this},single(){return {data:{id:'new',...this.data}}},
      maybeSingle(){
        if(table==='customer_access_links') return {data:{id:'link',expires_at:linkExpired?'2001-01-01':null,customer_id:'a',customers:customer,status}};
        if(table==='customer_sessions' && session === eq.customer_id) return {data:{
          revoked_at:revoked?'2026-01-01':null,customers:customer,customer_devices:{customer_id:session,status:'approved'},
          expires_at:new Date(Date.now()+(expired?-60000:60000)).toISOString()}};
        if(table==='customer_devices' && pending) return {data:{id:'d',customer_id:'a',status:pending}};
        return {data:null};
      }
    };
  }};
  const post = Function('NextResponse','supabaseAdmin','hashToken','generateRandomToken',code+';return POST')(response,db,v=>v,()=> 'fresh');
  return post({headers:new Map(),cookies:new Map(cookies ? [['registration_intent',{value:'fresh'}]] : []),json:async()=>({
    token:'link',requestApproval,backupToken:session,backupPendingToken:pending && 'link.nonce',fingerprint:'same',browser:'same',os:'same'
  })});
}
test('opening a link alone never requests approval and missing cookies fail closed',async()=>{
  assert.equal((await check({requestApproval:false})).status,'confirmation_required');
  assert.equal((await check({cookies:false})).code,400);
});
test('fresh browser requires approval', async()=>assert.equal((await check()).status,'pending'));
test('valid matching session resumes', async()=>assert.equal((await check({session:'a'})).alreadyApproved,true));
test('different customer and expired sessions require approval',async()=>{
  assert.equal((await check({session:'b'})).status,'pending');
  assert.equal((await check({session:'a',expired:true})).status,'pending');
});
test('revoked links and suspended customers fail before session reuse',async()=>{
  assert.equal((await check({status:'revoked',session:'a'})).code,410);
  assert.equal((await check({suspended:true,session:'a'})).code,403);
});
test('revoked session and expired link never resume',async()=>{
  assert.equal((await check({session:'a',revoked:true})).status,'pending');
  assert.equal((await check({session:'a',linkExpired:true})).code,410);
});
test('only approved registration can upgrade',async()=>{
  assert.equal((await check({pending:'pending'})).status,'pending');
  assert.equal((await check({pending:'blocked'})).success,false);
  assert.equal((await check({pending:'approved'})).alreadyApproved,true);
});
