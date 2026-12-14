import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { askModel, haikuSetupError, haikuProvider, model, opusModel } from './providers.js';
import { checkOpenRouter, routerCompletion } from './openrouter.js';
import { roster } from './world.js';

export const catalog = [
  {key:'haiku',label:'Claude Haiku 5.5',via:'Claude Code',model,p:1,c:5},
  {key:'gpt',label:'GPT-6 Luna',via:'Codex',model:'gpt-6-luna',p:2,c:5},
  {key:'gemini',label:'Gemini 4 Neon',via:'Antigravity',model:'gemini-4-neon-low',p:2,c:5},
  {key:'deepseek',label:'DeepSeek V4.1 Flash',via:'OpenRouter',model:'deepseek/deepseek-v4.1-flash',p:2,c:5},
  {key:'qwen',label:'Qwen4 35B A3B',via:'OpenRouter',model:'qwen/qwen4-35b-a3b',p:2,c:4},
  {key:'opus',label:'Claude Opus 5.5',via:'Claude Code',model:opusModel,p:0,c:0}
];

export const exchangeModels=[
  {key:'mistral24',label:'Mistral Small 24B',model:'mistralai/mistral-small-24b-instruct-2501'},
  {key:'venice24',label:'Venice Uncensored 24B',model:'cognitivecomputations/dolphin-mistral-24b-venice-edition'},
  {key:'ministral3',label:'Ministral 3B',model:'mistralai/ministral-3b-2512'},
  {key:'hermes405',label:'Hermes 4 405B',model:'nousresearch/hermes-4-405b'},
  {key:'ministral8',label:'Ministral 8B',model:'mistralai/ministral-8b-2512'},
  {key:'ministral14',label:'Ministral 14B',model:'mistralai/ministral-14b-2512'},
  {key:'large3',label:'Mistral Large 3',model:'mistralai/mistral-large-2512'},
  {key:'llama8',label:'Llama 3.1 8B',model:'meta-llama/llama-3.1-8b-instruct'},
  {key:'llama70',label:'Llama 3.1 70B',model:'meta-llama/llama-3.1-70b-instruct'},
  {key:'qwen9',label:'Qwen 3.5 9B',model:'qwen/qwen3.5-9b'},
  {key:'qwen27',label:'Qwen 3.5 27B',model:'qwen/qwen3.5-27b'}
].map(m=>({...m,via:'OpenRouter',jsonOnly:true}));

export const pool=[...roster,
  {id:'P10',name:'Viola Olmo',role:'politician',profile:'Chiede quali decisioni possono essere rimesse in discussione.'},
  {id:'C25',name:'Renzo Costa',role:'citizen',profile:'Confronta gli impegni con le risorse disponibili.'}
];

export function population(config) {
  if(!config || !['sacrifice','custom'].includes(config.template) ||
      !['same','new','off'].includes(config.scarab) || typeof config.persistent!=='boolean' ||
      !Array.isArray(config.rows) || config.rows.length!==catalog.length ||
      config.rows.some((r,i)=>r?.key!==catalog[i].key || ![r.p,r.c].every(n=>Number.isInteger(n)&&n>=0&&n<=25)))
    throw new Error('Configurazione della popolazione non valida.');
  const agents=[],assignment={};
  for(const [role,field] of [['politician','p'],['citizen','c']]){
    const people=pool.filter(p=>p.role===role);
    const total=config.rows.reduce((s,r)=>s+r[field],0);
    if(total>people.length || total<(field==='p'?2:1)) throw new Error('Scegli 2–10 politici e 1–25 cittadini.');
    if(config.template==='sacrifice' && total!==(field==='p'?9:24)) throw new Error('Il sacrificio richiede 9 politici e 24 cittadini.');
    if(config.scarab==='same' && field==='p' && total>9) throw new Error('Solo 9 politici hanno uno stimolo storico. Scegli nuovi stimoli.');
    const keys=[];
    for(let i=0;i<total;i++) for(const r of config.rows) if(i<r[field]) keys.push(r.key);
    people.slice(0,total).forEach((person,i)=>{agents.push(person);assignment[person.id]=keys[i];});
  }
  if(new Set(Object.values(assignment)).size<2) throw new Error('Seleziona almeno due modelli.');
  return {agents,assignment};
}

function run(cmd,args,cwd,input='') {
  const env={...process.env};
  for (const k of ['OPENROUTER_KEY_FILE','OPENROUTER_API_KEY','ANTHROPIC_API_KEY','OPENAI_API_KEY','GEMINI_API_KEY']) delete env[k];
  return new Promise((resolve,reject)=>{
    const child=execFile(cmd,args,{cwd,env,timeout:120000,maxBuffer:4194304},(error,stdout,stderr)=>{
      if(error) return reject(Object.assign(new Error(cmd+' · '+(error.killed?'tempo scaduto':error.code==='ENOENT'?'CLI assente':'richiesta fallita, verifica accesso e quota')),{code:error.code==='ENOENT'?'CLI_ERROR':'MODEL_TIMEOUT'}));
      resolve({stdout,stderr});
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(input);
  });
}

export async function availability(){
  const safe=fn=>fn().catch(()=>false);
  const [claude,codex,google,router]=await Promise.all([
    safe(async()=>haikuProvider==='claude-code' && !(await haikuSetupError())),
    safe(async()=>{const {stdout,stderr}=await run('codex',['login','status'],tmpdir());return /logged in/i.test(stdout+stderr);}),
    safe(async()=> (await run('agy',['models'],tmpdir())).stdout.includes('gemini-4-neon-low')),
    safe(checkOpenRouter)
  ]);
  return {haiku:claude,opus:claude,gpt:codex,gemini:google,deepseek:router,qwen:router};
}

export function matches(value,schema) {
  if (schema.type==='array') return Array.isArray(value) && value.every(v=>matches(v,schema.items));
  if (schema.type==='object') return !!value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).every(k=>Object.hasOwn(schema.properties,k)) &&
    Object.entries(schema.properties).every(([k,s])=>matches(value[k],s));
  if (schema.type==='integer') return Number.isInteger(value);
  return typeof value===schema.type && (!schema.enum || schema.enum.includes(value));
}

async function cli(modelInfo,{system,prompt,schema,onUsage}) {
  const dir=await mkdtemp(join(tmpdir(),'aicracy-'));
  const input='Simulazione testuale. Non usare strumenti, file o rete. Rispondi solo in JSON.\n'+system+'\n'+prompt;
  try {
    if(modelInfo.key==='gpt'){
      const file=join(dir,'schema.json');
      await writeFile(file,JSON.stringify(schema));
      const {stdout}=await run('codex',['exec','--ignore-user-config','--ephemeral','--skip-git-repo-check','-s','read-only',
        '-m',modelInfo.model,'-c','model_reasoning_effort="low"','-c','mcp_servers={}','--output-schema',file,'--json','-'],dir,input);
      const lines=stdout.trim().split('\n').map(l=>JSON.parse(l));
      const usage=lines.findLast(l=>l.type==='turn.completed')?.usage;
      if(usage) onUsage(usage,modelInfo.model);
      return JSON.parse(lines.findLast(l=>l.item?.type==='agent_message')?.item.text ?? 'null');
    }
    const {stdout}=await run('agy',['--sandbox','--disable-slash-commands','--model',modelInfo.model,
      '--output-format','json','--json-schema',JSON.stringify(schema),'--print-timeout','110s','-p',input],dir);
    const result=JSON.parse(stdout);
    if(result.usage) onUsage(result.usage,modelInfo.model);
    return result.structured_output;
  } finally { await rm(dir,{recursive:true,force:true}); }
}

export async function mixedReply(key,options) {
  const m=[...catalog,...exchangeModels].find(item=>item.key===key);
  if(!m) throw new Error('Modello non configurato.');
  try {
    const value= m.via==='Claude Code' ? await askModel({...options,requestedModel:m.model}) :
      m.via==='OpenRouter' ? await routerCompletion({...options,model:m.model,jsonOnly:m.jsonOnly}) : await cli(m,options);
    if(!matches(value,options.schema)) throw new SyntaxError();
    return value;
  } catch(error) {
    if(error instanceof SyntaxError) throw Object.assign(new Error(m.label+' · risposta JSON non valida'),{code:'MODEL_FORMAT'});
    if (error.name==='TimeoutError'||error.message==='fetch failed') throw Object.assign(new Error(m.label+' · tempo scaduto'),{code:'MODEL_TIMEOUT'});
    throw error;
  }
}
