import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

/** The chat role must read OPENAI_API_STYLE like every other role, so a provider that only speaks chat completions can opt in; the default stays on Responses. */
test('chat provider honors OPENAI_API_STYLE and defaults to Responses',()=>{
 const code=`const {config}=await import(${JSON.stringify(pathToFileURL(resolve('src/config.ts')).href)});console.log(JSON.stringify(config.provider.apiStyle??null))`;
 const styleOf=(style?:string)=>{
  const env={...process.env,DOTENV_CONFIG_PATH:'/nonexistent-kamakura-offline-test'};
  delete env.OPENAI_API_STYLE;
  if(style!==undefined)env.OPENAI_API_STYLE=style;
  const run=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',code],{env,encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  return JSON.parse(run.stdout) as string|null;
 };
 assert.equal(styleOf(),null);
 assert.equal(styleOf(' chat '),'chat');
 assert.equal(styleOf('responses'),'responses');
});
