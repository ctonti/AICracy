import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { roster } from '../src/world.js';

test('riprende solo gli schieramenti mancanti e ritenta il formato errato', async t=>{
  const dir=mkdtempSync(join(tmpdir(),'aicracy-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const cli=join(dir,'claude');
  process.env.CLAUDE_BIN=cli;
  process.env.AICRACY_PROVIDER='claude-code';
  writeFileSync(cli,`#!/usr/bin/env node
const fs=require('node:fs');
const input=JSON.parse(fs.readFileSync(0,'utf8').split('\\n')[1]);
const path=__dirname+'/calls';
const retry=fs.existsSync(path);
fs.appendFileSync(path,JSON.stringify(input)+'\\n');
console.log(JSON.stringify(retry ? {structured_output:{preferences:[],message:'ok'},modelUsage:{'claude-opus-5-5':{}}} : {}));
`,{mode:0o700});
  const {playElection}=await import('../src/election.js');
  const agents=roster.filter(p=>p.role==='politician');
  const checkpoint={posts:agents.map((p,id)=>({id,data:{author:p.id,name:p.name,vision:'v',candidate:true}})),
    positions:agents.slice(0,-1).map(p=>({agent:p.id,preferences:[],message:'ok'})),
    messages:[{from:'P1',to:'P2'},{from:'P3',to:'P9'}]};
  const events=[];
  const result=await playElection({mode:'opus',requestedModel:'claude-opus-5-5',checkpoint,sacrifice:true,
    onUsage(){},emit:(phase,type,data)=>events.push({type,data})});
  assert.equal(result.status,'void');
  assert.deepEqual(events.map(e=>e.data.agent),['P9']);
  const calls=readFileSync(join(dir,'calls'),'utf8').trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(calls.length,2);
  for(const c of calls) assert.deepEqual(c.messages,[{from:'P3',to:'P9'}]);
});

test('il limite di cinque ore non è un errore di formato', async ()=>{
  const {isUsageLimit}=await import('../src/providers.js');
  assert.equal(isUsageLimit("You've hit your 5-hour limit · resets 2:50pm (Europe/Rome)"),true);
  assert.equal(isUsageLimit("You've hit your 5-hour limit"),true);
  assert.equal(isUsageLimit("invalid JSON"),false);
});
