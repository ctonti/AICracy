import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

async function readKey() {
  const file = process.env.OPENROUTER_KEY_FILE;
  if (!file) throw new Error('Percorso OPENROUTER_KEY_FILE mancante.');
  const raw = await readFile(file, 'utf8').catch(() => {
    throw new Error('File delle credenziali OpenRouter non leggibile.');
  });
  const keys = raw.match(/sk-or-v1-[a-zA-Z0-9_-]{32,}/g);
  if (keys?.length !== 1) throw new Error('Attesa una sola chiave OpenRouter nel file.');
  return keys[0];
}

export async function checkOpenRouter() {
  const key = await readKey();
  const response = await fetch('https://openrouter.ai/api/v1/key', {
    headers: { Authorization: 'Bearer ' + key },
    redirect: 'error', signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error('Verifica OpenRouter fallita (HTTP ' + response.status + ').');
  const { data } = await response.json();
  if (!data || typeof data.usage !== 'number') throw new Error('Risposta OpenRouter inattesa.');
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await checkOpenRouter();
    console.log('Autenticazione OpenRouter riuscita.');
  } catch (error) {
    console.error(error.cause?.code ?? error.message);
    process.exitCode = 1;
  }
}

export async function routerCompletion({model, system, prompt, schema, onUsage,jsonOnly=false}) {
  const key = await readKey();
  if(jsonOnly) system+='\nRispondi esclusivamente con un oggetto JSON valido conforme a questo schema, senza commenti o altre proprietà. '+JSON.stringify(schema);
  const plain=model==='meta-llama/llama-3.1-70b-instruct';
  const structured=!jsonOnly || /^(mistralai\/ministral-|mistralai\/mistral-large-|meta-llama\/llama-3\.1-8b|qwen\/qwen3\.5-)/.test(model);
  const maxTokens=model==='qwen/qwen3.5-27b'?8192:2048;
  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(maxTokens>2048?300000:120000),
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({model, provider:{require_parameters:true}, ...(jsonOnly?{max_tokens:maxTokens}:{max_tokens:16384,reasoning:{effort:"low"}}),
      messages:[{role:'system',content:system},{role:'user',content:prompt}],
      response_format:plain?undefined:structured
        ? {type:'json_schema',json_schema:{name:'intervento',strict:true,schema}}
        : {type:'json_object'}})
  });
  if(response.status===429 && jsonOnly){
    const seconds=Number(response.headers.get('retry-after'))||60;
    throw Object.assign(new Error('OpenRouter · limite temporaneo di richieste.'),{
      code:'ROUTER_LIMIT',retryAfter:Math.max(1,seconds)*1000
    });
  }
  if (!response.ok) throw Object.assign(new Error('OpenRouter HTTP '+response.status),{
    code:response.status>=500 || response.status===429 ? 'MODEL_TIMEOUT' : 'ROUTER_ERROR'
  });
  const result=await response.json();
  const u=result.usage;
  if(u) onUsage({input_tokens:u.prompt_tokens,output_tokens:u.completion_tokens,cost:u.cost},result.model);
  if(result.model!==model) throw new Error('Modello OpenRouter inatteso per '+model);
  const first=result.choices?.[0];
  if(first?.finish_reason==='length') throw new SyntaxError('Risposta troncata');
  const content=first?.message?.content;
  if(typeof content!=='string') throw new SyntaxError('Risposta mancante');
  const fenced=content.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return JSON.parse(fenced?.[1] ?? content);
}
