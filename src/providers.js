import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

export const scarabDirectory = resolve(process.env.SCARAB_DIR || '.scarab');
export const model = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';
export const opusModel = 'claude-opus-5-5';
export const haikuProvider = process.env.AICRACY_PROVIDER || 'claude-code';
const claudeCommand = process.env.CLAUDE_BIN || 'claude';

if (!['claude-code', 'api'].includes(haikuProvider)) {
  throw new Error('AICRACY_PROVIDER deve essere claude-code oppure api.');
}

function runClaude(args, { input = '', timeout = 10_000 } = {}) {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_SIMPLE;
  return new Promise(resolve => {
    const child = execFile(claudeCommand, args, { env, timeout, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      let output;
      try {
        output = JSON.parse(stdout);
      } catch {
        output = null;
      }
      resolve({ error, output });
    });
    child.stdin.on('error', () => { /* An early CLI exit is reported by execFile. */ });
    child.stdin.end(input);
  });
}

export async function haikuSetupError() {
  if (haikuProvider === 'api') {
    return process.env.ANTHROPIC_API_KEY?.trim() ? '' : 'Imposta ANTHROPIC_API_KEY in .env per usare la modalità API.';
  }
  const { error, output } = await runClaude(['auth', 'status', '--json']);
  if (output?.loggedIn) return '';
  if (error?.code === 'ENOENT') return 'Claude Code non è nel PATH. Imposta CLAUDE_BIN in .env con il percorso di claude.';
  if (output?.loggedIn === false) return 'Accedi a Claude Code dal terminale con claude auth login, poi ricarica la piazza.';
  return 'Impossibile verificare il login di Claude Code. Controlla il comando claude auth status nel terminale.';
}

export function isUsageLimit(message) {
  return /rate.limit|hit your (?:[0-9-]+(?:hour|day|week|month) )?limit|usage limit|quota|limit reached|\/upgrade|resets? (?:at |\d+:)/i.test(message);
}

async function askClaudeCode({ system, prompt, schema, onUsage, requestedModel }) {
  const selected = requestedModel ?? model;
  const { error, output } = await runClaude([
    '-p', '--safe-mode', '--strict-mcp-config', '--tools', '', '--no-session-persistence',
    '--model', selected, '--effort', 'low', '--output-format', 'json', '--json-schema', JSON.stringify(schema),
    '--system-prompt', system,
  ], { input: prompt, timeout: 90_000 });
  if (error || output?.is_error || !output?.structured_output) {
    const message = String(output?.result ?? '').toLowerCase();
    if (isUsageLimit(message)) {
      const reset = String(output?.result).match(/resets? (?:at )?\d+:\d+(?:am|pm)?(?: \([A-Za-z_/]+\))?/i);
      const failure = new Error('Claude Code ha raggiunto il limite di utilizzo del conto.' + (reset ? ' ' + reset[0] : ''));
      const clock = reset?.[0].match(/(\d+):(\d+)(am|pm) \(Europe\/Rome\)/i);
      if (clock && message.includes('5-hour')) {
        const [h,m] = new Intl.DateTimeFormat('it-IT',{timeZone:'Europe/Rome',hour:'2-digit',minute:'2-digit'}).format(new Date()).split(':').map(Number);
        const hour = Number(clock[1])%12 + (clock[3].toLowerCase()==='pm'?12:0);
        const minutes = ((hour-h)*60+Number(clock[2])-m+1440)%1440;
        if (minutes<=300) failure.retryAfter=(minutes+1)*60000;
      }
      throw failure;
    }
    if (error?.killed) {
      const timeout = new Error('Claude Code non ha risposto entro 90 secondi.');
      timeout.code = 'MODEL_TIMEOUT';
      throw timeout;
    }
    if (/not logged in|please run \/login|authentication/.test(message)) {
      throw new Error('Il login di Claude Code è scaduto. Accedi di nuovo dal terminale.');
    }
    if (error?.code === 'ENOENT') throw new Error('Claude Code non è nel PATH.');
    const detail = String(output?.subtype ?? error?.code ?? 'formato mancante').slice(0,60);
    throw Object.assign(new Error('Claude Code non ha restituito una risposta strutturata con il modello ' + selected + ' (' + detail + ').'), {code:'MODEL_FORMAT'});
  }
  const names = Object.keys(output.modelUsage ?? {});
  if (selected === opusModel && !names.includes(selected)) throw new Error('Modello Opus non confermato da Claude Code.');
  const actualModel = names.find(name => name === selected) ?? names[0] ?? selected;
  onUsage(output.usage, actualModel);
  return output.structured_output;
}

export async function scarabAvailable() {
  const files = ['server.js', 'node_modules/@modelcontextprotocol/client/package.json'];
  try {
    await Promise.all(files.map(file => access(join(scarabDirectory, file))));
    return true;
  } catch {
    return false;
  }
}

export async function connectScarab(probability) {
  // Resolve the same SDK entry points as Scarab's own Claude Code hook.
  const { createRequire } = await import('node:module');
  const require = createRequire(join(scarabDirectory, 'package.json'));
  const load = specifier => import(pathToFileURL(require.resolve(specifier)).href);
  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    load('@modelcontextprotocol/client'), load('@modelcontextprotocol/client/stdio'),
  ]);
  const client = new Client({ name: 'aicracy', version: '0.1.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(scarabDirectory, 'server.js')],
    cwd: scarabDirectory,
    env: { SCARAB_PROBABILITY: String(probability), SCARAB_LANGUAGE: 'it', SCARAB_REPRESENTATION: 'minimal' },
  });
  try {
    await client.connect(transport, { timeout: 5000 });
  } catch (error) {
    await client.close();
    throw new Error('Impossibile avviare Scarab: ' + error.message);
  }
  return {
    async draw() {
      const result = await client.callTool({ name: 'scarab', arguments: {} }, { timeout: 3000 });
      const stimulus = result.structuredContent?.stimulus;
      if (result.isError || (probability === 1 ? !stimulus?.trim() : stimulus !== null)) {
        throw new Error('Scarab ha restituito uno stimolo incompatibile con la condizione.');
      }
      return stimulus;
    },
    close: () => client.close(),
  };
}

export async function askModel(options) {
  return haikuProvider === 'claude-code' ? askClaudeCode(options) : askAnthropicApi(options);
}

async function askAnthropicApi({ system, prompt, schema, onUsage }) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model, max_tokens: 800, system,
          messages: [{ role: 'user', content: prompt }],
          output_config: { format: { type: 'json_schema', schema } },
        }),
        signal: AbortSignal.timeout(45_000),
      });
    } catch (error) {
      if (attempt === 2) throw new Error('Anthropic non raggiungibile: ' + error.message);
    }
    if (response?.ok) {
      const message = await response.json();
      onUsage(message.usage, message.model);
      if (message.stop_reason !== 'end_turn') {
        throw new Error('Haiku ha interrotto la risposta (' + message.stop_reason + ').');
      }
      return JSON.parse(message.content.filter(block => block.type === 'text').map(block => block.text).join(''));
    }
    if (response && (attempt === 2 || ![408, 429, 500, 502, 503, 504, 529].includes(response.status))) {
      throw new Error('Anthropic ha restituito HTTP ' + response.status + '. Verifica modello, chiave e disponibilità del conto.');
    }
    await delay(700 * (attempt + 1));
  }
}
