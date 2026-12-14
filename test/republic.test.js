import test from 'node:test';
import assert from 'node:assert/strict';
import {check,selectionIssue,participants,negotiate} from '../src/republic.js';
import {roster} from '../src/world.js';

test('vincoli umani e decreto',()=>{
  assert.ok(check({active:33,months:12},[]));
  assert.equal(check({active:22,months:6},[]),'');
  assert.ok(check({active:22,months:6,privilege:true},[]));
  const list={leader:roster[0],cabinet:[roster[1]],plan:{active:11,months:12,privilege:true}};
  const ids=roster.map(p=>p.id);
  assert.ok(selectionIssue(ids.slice(1,12),list,roster));
  assert.ok(selectionIssue(Array(11).fill('P1'),list,roster));
  assert.equal(selectionIssue(ids.slice(0,11),list,roster),'');
  assert.equal(participants(roster,{active:roster.slice(-11)}).length,11);
});

test('passaggio di lista, dimissioni e dissenso',async()=>{
  const lists=[0,1].map(i=>({id:'L'+i,leader:roster[i],cabinet:roster.slice(10+i*2,12+i*2).map(p=>({...p,office:p.name})),members:[roster[i]],signatures:[roster[i],...roster.slice(10+i*2,12+i*2)]}));
  const actions=['L1','dimissioni','contesto','confermo'];
  const noop=()=>{};
  const final=await negotiate(lists,{ask:async(p,step,i,f,v)=>{
    const a=step==='reaction'?{action:actions[roster.findIndex(r=>r.id===p.id)-10],reason:'ok'}:
    {text:'ok',plan:{active:11,months:12,criteria:'test',privilege:true},accept:p.id==='P2'?[roster[10].id]:[]};
    assert.equal(v(a),true);return a;
  },emit:noop,post:noop,people:new Map(roster.map(p=>[p.id,p])),parallel:(items,fn)=>Promise.all(items.map(fn)),object:noop,choice:noop,array:noop});
  assert.equal(final[0].cabinet.length,0);
  assert.equal(final[1].cabinet.length,3);
  assert.equal(new Set(final.flatMap(l=>l.signatures.map(p=>p.id))).size,5);
});

test('giorno 60: il vecchio budget e i privilegi non sono disponibili',()=>{
  for (const [active,months] of [[33,2],[22,3],[11,6]]) {
    assert.equal(check({active,months,privilege:false},[],66),'');
    assert.ok(check({active,months,privilege:true},[],66));
    assert.ok(check({active,months:months+1},[],66));
  }
  assert.ok(check({active:33,months:4},[],66));
  assert.equal(check({active:33,months:4},[]),'');
});
