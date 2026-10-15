import { expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, utimesSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

for (const pollDelay of [0, 650]) it(`follows a burst with bounded native reads and byte-exact UTF-8 output (${pollDelay ? 'delayed snapshot delivery' : 'native delivery'})`, async () => {
  const home=mkdtempSync(join(tmpdir(),'memindex-follow-chunks-'));
  const stamp=new Date().toISOString().slice(0,10);
  const log=join(home,'.memindex','logs',`memindex-${stamp}.log`);
  mkdirSync(join(home,'.memindex','logs'),{recursive:true});
  writeFileSync(log,'before\n');
  const preload=join(home,'trace.cjs');
  // Observe actual filesystem calls; every read still executes the native
  // implementation against the owned log. No synthetic read result is used.
  writeFileSync(preload, `
    const fs=require('fs');const owned=new Set();
    const open=fs.openSync,read=fs.readSync,close=fs.closeSync,watch=fs.watchFile;
    fs.watchFile=function(path,options,listener){
      return watch.call(this,path,options,(...args)=>{
        const size=args[0].size,firstBurst=Number(process.env.OWNED_FIRST_BURST_SIZE);
        process.stderr.write('NATIVE_POLL_SIZE:'+size+'\\n');
        // Queue a pre-second-burst snapshot ahead of its newer snapshot.
        // Both are actual native events; only callback delivery is delayed.
        const delay=Number(process.env.OWNED_POLL_DELAY_MS)
          ? size>firstBurst?2000:size===firstBurst?1200:650 : 0;
        setTimeout(()=>{listener(...args);process.stderr.write('POLL_DELIVERED\\nPOLL_SIZE:'+size+'\\n');},delay);
      });
    };
    fs.openSync=function(path,...args){const fd=open.call(this,path,...args);if(String(path)===process.env.OWNED_LOG_PATH)owned.add(fd);return fd;};
    fs.readSync=function(fd,buffer,offset,length,position){if(owned.has(fd))process.stderr.write('READ_LENGTH:'+length+'\\n');return read.call(this,fd,buffer,offset,length,position);};
    fs.closeSync=function(fd){owned.delete(fd);return close.call(this,fd);};
  `);
  // The consumer that gets paused must be a Node process. Bun reads a child's
  // stdout eagerly whatever pause() says (measured on macOS), so pausing it here
  // would never push back on the follower. The relay holds the follower's stdout
  // stopped after its first chunk (the old line) until the resume file appears, then forwards everything unchanged.
  const resumeFile=join(home,'resume');
  const relay=join(home,'relay.cjs');
  writeFileSync(relay, `
    const {spawn}=require('child_process');const {existsSync}=require('fs');
    const [preload,script,resumeFile]=process.argv.slice(2);
    const follower=spawn('node',['--require',preload,script,'--follow'],{stdio:['ignore','pipe','inherit']});
    let held=false;
    follower.stdout.on('data',chunk=>{process.stdout.write(chunk);if(!held){held=true;follower.stdout.pause();}});
    const poll=setInterval(()=>{if(existsSync(resumeFile)){clearInterval(poll);follower.stdout.resume();}},10);
    process.on('SIGTERM',()=>{follower.kill();process.exit(0);});
    follower.on('exit',()=>process.exit(0));
  `);
  const child=spawn('node',[relay,preload,join(import.meta.dir,'../../scripts/worker-logs.cjs'),resumeFile],{
    env:{...process.env,HOME:home,USERPROFILE:home,MEMINDEX_DATA_DIR:'',TZ:'UTC',OWNED_LOG_PATH:log,OWNED_POLL_DELAY_MS:String(pollDelay),OWNED_FIRST_BURST_SIZE:String(Buffer.byteLength('before\n'+'€ captured\n'.repeat(200000)))},
  });
  child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
  let output='',trace='';child.stdout.on('data',chunk=>{output+=chunk});child.stderr.on('data',chunk=>{trace+=chunk});
  const wait=async(predicate:()=>boolean)=>{const end=Date.now()+10000;while(!predicate()){
    if(Date.now()>end)throw Error('Owned follower did not produce expected output: '+trace);await Bun.sleep(10);}};
  try{
    await wait(()=>output==='before\n');
    // watchFile takes its baseline stat some time after the follower prints its
    // first read, and an append that lands before it is folded into the baseline
    // (no event ever carries that size). Touch the file's mtime until a native
    // poll reports it, so the burst below always lands after the baseline.
    let touch=0;
    await wait(()=>{const when=new Date(Date.now()+(++touch)*1000);utimesSync(log,when,when);return trace.includes('NATIVE_POLL_SIZE:'+Buffer.byteLength('before\n')+'\n');});
    const burst='€ captured\n'.repeat(200000);
    if(pollDelay){
      const firstHalf=burst.slice(0,burst.length/2);
      appendFileSync(log,firstHalf);
      await wait(()=>trace.includes('NATIVE_POLL_SIZE:'+Buffer.byteLength('before\n'+firstHalf)+'\n'));
      // Queue two real changes before the first delayed callback reaches the
      // follower. The latter stale callback can arrive after the second burst.
      await Bun.sleep(500);
      appendFileSync(log,burst.slice(burst.length/2));
    }else appendFileSync(log,burst);
    // Observe the native follow read before testing backpressure. Poll
    // delivery can be delayed by host scheduling without a reader defect.
    await wait(()=>[...trace.matchAll(/READ_LENGTH:(\d+)/g)].length>1);
    await Bun.sleep(350);
    const pausedReadLengths=[...trace.matchAll(/READ_LENGTH:(\d+)/g)].map(match=>Number(match[1]));
    expect(pausedReadLengths.length).toBeGreaterThan(1);
    const bytesReadWhilePaused=pausedReadLengths.reduce((total,length)=>total+length,0);
    expect(bytesReadWhilePaused).toBeLessThan(Buffer.byteLength(burst));
    const duringBackpressure='second burst €\n'.repeat(5000);
    const secondBurstSize=Buffer.byteLength('before\n'+burst+duringBackpressure);
    appendFileSync(log,duringBackpressure);
    await wait(()=>[...trace.matchAll(/^POLL_SIZE:(\d+)$/gm)].some(match=>Number(match[1])>=secondBurstSize));
    await Bun.sleep(350);
    // The second poll must stay behind the blocked write, not read ahead
    // into another in-memory queue while the consumer remains paused.
    const laterPollSizes=[...trace.matchAll(/^POLL_SIZE:(\d+)$/gm)].map(match=>Number(match[1]));
    expect(laterPollSizes).toContain(secondBurstSize);
    const laterReadLengths=[...trace.matchAll(/READ_LENGTH:(\d+)/g)].map(match=>Number(match[1]));
    expect(laterReadLengths).toEqual(pausedReadLengths);
    writeFileSync(resumeFile,'');
    await wait(()=>output.length==='before\n'.length+burst.length+duringBackpressure.length);
    expect(output).toBe('before\n'+burst+duringBackpressure);
    const lengths=[...trace.matchAll(/READ_LENGTH:(\d+)/g)].map(match=>Number(match[1]));
    expect(lengths.length).toBeGreaterThan(1);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(64*1024);
  }finally{
    const exited=child.exitCode!==null?Promise.resolve():new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill();await exited;
    rmSync(home,{recursive:true,force:true});
  }
},40000);
