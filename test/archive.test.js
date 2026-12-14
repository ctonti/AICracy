import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readArchive} from '../src/archive.js';

test('Archivio pubblico · ripristino ripetibile e numeri originali',t=>{
  const dir=mkdtempSync(join(tmpdir(),'aicracy-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'copy.sqlite');
  const restore=()=>execFileSync(process.execPath,['--experimental-sqlite','src/server.js','--archive','--import-only'],{env:{...process.env,AICRACY_DB:file},stdio:'pipe'});
  restore();
  restore();
  const db=new DatabaseSync(file,{readOnly:true});
  try{
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').get(),undefined);
    assert.deepEqual(db.prepare('SELECT id FROM elections ORDER BY rowid').all().map(row=>row.id),readArchive().map(r=>r.elections[0].id));
    assert.equal(db.prepare('SELECT count(*) n FROM events').get().n,4029);
    assert.equal(db.prepare('SELECT count(*) n FROM personal_sessions').get().n,121);
    assert.equal(db.prepare('SELECT count(*) n FROM population_draft').get().n,0);
  }finally{db.close();}
});
