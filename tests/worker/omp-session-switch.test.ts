import { expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
// The test ends when the fixture exits. The bound only catches a hang: the
// fixture needs a few seconds on a quiet machine, and the old 8 s bound was
// overrun on a busy CI runner (AMEM-73).
const FIXTURE_HANG_GUARD_MS = 45_000;
for (const event of ['session_switch','session_branch']) {
for (const timing of ['settled','delayed']) {
 it(`starts a distinct worker session after OMP ${event} (${timing})`,async()=>{
  const dataDir=mkdtempSync(join(tmpdir(),'owned-omp-switch-'));
  let child:ReturnType<typeof Bun.spawn>|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   child=Bun.spawn([process.execPath,'tests/fixtures/omp/session-switch.ts',event,timing],{env:{...process.env,MEMINDEX_DATA_DIR:dataDir},stdout:'pipe',stderr:'pipe'});
   const exit=await Promise.race([child.exited,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error(`Owned OMP fixture did not exit within ${FIXTURE_HANG_GUARD_MS} ms`)),FIXTURE_HANG_GUARD_MS)})]);
   const out=await new Response(child.stdout).text()+await new Response(child.stderr).text();
   expect(exit,out).toBe(0);
  }finally{if(timer)clearTimeout(timer);if(child&&child.exitCode===null){child.kill();await child.exited}rmSync(dataDir,{recursive:true,force:true})}
 },FIXTURE_HANG_GUARD_MS+15_000);
}

}
