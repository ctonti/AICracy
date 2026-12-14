# Proseguire AICracy

Fai un fork, crea un ramo e apri una pull request indicando la domanda che vuoi esaminare, la modifica e i controlli eseguiti. Il codice del progetto è distribuito con [GPL-3.0-only](LICENSE). Scarab è un progetto esterno con una propria licenza.

- Il motore è in `src/election.js`. Le fasi successive sono in `src/republic.js`, `src/final.js`, `src/rebellion.js` e `src/exchange.js`.
- I fornitori sono configurati in `src/providers.js`, `src/mixed.js` e `src/openrouter.js`. Un nuovo adattatore deve validare lo schema e rifiutare voti ambigui.
- Il server è in `src/server.js`. La piazza e il laboratorio sono in `public/`. Per la versione offline usa `npm run offline`.
- Esegui `npm test` e verifica la vista interessata. I test possono usare risposte simulate.

## Riprodurre le analisi

Dalla radice del progetto, con Node.js 22.13 o successivo e una shell POSIX, puoi ricostruire i dati senza invocare un modello.

```sh
export AICRACY_DB="$PWD/data/storico.sqlite"
npm run archive -- --import-only
node --experimental-sqlite analysis/scarab.mjs
node --experimental-sqlite analysis/linguaggio.mjs
node analysis/render-linguaggio.mjs
```

I modelli servono solo per nuove generazioni. Per una nuova serie a consumo conserva i risultati originali e usa un percorso separato per i nuovi dati. Registra modello, versione, ordine, testi e interventi modificati, numero di tentativi e risultati aggregati. Distingui sempre una replica da un nuovo ramo politico.

I file in `archive/` sono la fotografia delle prime 40 partite. Una partita contiene metadati, eventi e, quando disponibili, relazioni con i rami, configurazioni, consumi e sedute. Il campo `private` regola la visibilità nella simulazione. Il database SQLite e il registro temporaneo dei voti devono restare locali. Non includere chiavi, trascrizioni umane, file di accesso o percorsi personali nelle proposte.
