// Runs TfL's real messages (now, and the coming weeks) through Tube Surf and lists what looks wrong.
//   node tools/daily-check.js              the live site
//   node tools/daily-check.js index.html   a local copy
//   add --save-reviewed after reading every message, to record them in tools/reviewed.json (only new ones are then listed)
//   add --self-test to also run the page's own self-test (about 3 minutes)
// Exit code: 0 nothing flagged, 1 something to look at, 2 the check itself could not run.
const {chromium}=require('playwright'),fs=require('fs');
const URL_='https://jchenmotiondesign.github.io/tubesurf/',args=process.argv.slice(2),file=args.find(a=>!a.startsWith('--')),self=args.includes('--self-test'),SEEN=__dirname+'/reviewed.json';
const reviewed=new Set(fs.existsSync(SEEN)?JSON.parse(fs.readFileSync(SEEN,'utf8')):[]),key=m=>require('crypto').createHash('sha1').update([m.id,m.cat,m.reason,m.trains,m.rest,m.whole,...m.drawn].join('|')).digest('hex').slice(0,12);
const EXPOSE='window.__dbg={stnKeys,sectionsFromText,lineStations,stopOn,get status(){return status},get lastOk(){return lastOk},get lines(){return lines},get net(){return net},get closed(){return closedStations},get steps(){return stepStations},get unplaced(){return unplacedStations},clean,baseKind};\n';
const iso=d=>`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
(async()=>{
  const flags=[],seen=new Map(),errors=[];
  const b=await chromium.launch(),ctx=await b.newContext({viewport:{width:1400,height:900},timezoneId:'Europe/London',locale:'en-GB'}),p=await ctx.newPage();
  p.on('pageerror',e=>errors.push(e.message));
  let html=file?fs.readFileSync(file,'utf8'):await(await ctx.request.get(URL_+'?check='+Date.now())).text();
  const version=(html.match(/VERSION='([^']+)'/)||[])[1];
  const at=html.lastIndexOf('\n})();');if(!version||at<0)throw Error('page not as expected');
  html=html.slice(0,at+1)+EXPOSE+html.slice(at+1);
  await p.route(u=>u.href.startsWith(URL_),r=>r.fulfill({body:html,contentType:'text/html'}));
  await p.goto(URL_+(self?'?selftest':''),{waitUntil:'domcontentloaded'});
  await p.waitForFunction(()=>window.__dbg&&__dbg.lastOk>0&&__dbg.stnKeys.size>350,null,{timeout:60000});
  const n=await p.evaluate(()=>__dbg.lines.length);if(n<19)flags.push(`only ${n} lines loaded (expected 19)`);
  // now, the four buttons, each of the next 7 days, then Saturday and Sunday for the next 10 weeks
  const days=new Set(),t=new Date();t.setHours(12,0,0,0);
  for(let i=1;i<=70;i++){const d=new Date(t);d.setDate(d.getDate()+i);if(i<=7||[0,6].includes(d.getDay()))days.add(iso(d))}
  const failed=[];
  for(const w of['bNow','bToday','bWknd','bNext',...days]){
    const t0=await p.evaluate(()=>__dbg.lastOk);await p.waitForTimeout(400);
    if(w[0]==='2')await p.evaluate(d=>{const i=document.getElementById('day');i.value=d;i.dispatchEvent(new Event('change'))},w);
    else await p.evaluate(id=>document.getElementById(id).click(),w);
    if(!await p.waitForFunction(t=>__dbg.lastOk>t,t0,{timeout:30000}).then(()=>1,()=>0)){failed.push(w);continue}
    await p.waitForTimeout(300);
    const r=await p.evaluate(async()=>{
      const out=[];
      for(const[id,ss]of Object.entries(__dbg.status))for(const s of ss){if(s.cat==='good')continue;
        const seq=await __dbg.lineStations(id),names=seq?[...new Set(seq.stations.map(x=>__dbg.clean(x.name)))]:[];
        const pts=names.map(n=>[n,__dbg.stopOn(n,id)?.p]).filter(x=>x[1]);
        const near=q=>pts.map(([n,p])=>[Math.hypot(p[0]-q[0],p[1]-q[1]),n]).sort((a,b)=>a[0]-b[0])[0]?.[1]||'?';
        out.push({id,desc:s.desc,cat:s.cat,reason:s.reason||'',miss:s.miss||[],skipped:s.skipped||[],trains:!!s.trains,rest:!!s.rest,whole:!s.found&&!s.rest&&!s.trains,
          drawn:(s.paths||[]).map(P=>`${near(P[0])} – ${near(P.at(-1))} [${P.kind||__dbg.baseKind(s)}]`)})}
      return{period:document.getElementById('period').textContent,out,closed:__dbg.closed.map(c=>c.name),unplaced:__dbg.unplaced}});
    for(const m of r.out){const k=m.id+'|'+m.reason,o=seen.get(k)||seen.set(k,{...m,periods:[]}).get(k);o.periods.push(r.period)}
    if(r.closed.length)console.log(`Stations closed, ${r.period}: ${r.closed.join(', ')}`);
    for(const u of r.unplaced)if(!flags.includes('station not found on the map: '+u))flags.push('station not found on the map: '+u);
  }
  if(failed.length)flags.push('TfL did not answer for: '+failed.join(', '));
  console.log(`\nTube Surf ${version}: ${seen.size} different line messages\n`);
  let known=0;
  for(const m of seen.values()){
    const why=[];
    if(m.miss.length)why.push('place not found: '+m.miss.join(', '));
    for(const x of m.skipped)if(x.why==='unclear')why.push('not drawn: '+x.text);
    if(m.whole&&m.cat!=='closed'&&/\bbetween\b|\bfrom\b[^.]*\bto\b/i.test(m.reason))why.push('drawn on the whole line though the text names a section');
    if(m.trains&&/\bno service\b|\bsuspended\b|\bclosed\b/i.test(m.reason))why.push('treated as a notice about single trains, but mentions a closure');
    if(why.length)flags.push(`${m.id}: ${why.join('; ')}`);
    if(!why.length&&reviewed.has(key(m))){known++;continue}
    console.log(`${why.length?'!! ':'NEW'} ${m.id} · ${m.desc} · ${m.periods.slice(0,4).join(', ')}${m.periods.length>4?` +${m.periods.length-4}`:''}\n     TfL:   ${m.reason.replace(/\s+/g,' ')}\n     Drawn: ${m.trains?'nothing (single trains only)':m.rest?'rest of line, plus '+m.drawn.join('; '):m.whole?'whole line':m.drawn.join('; ')}${m.skipped.some(x=>x.why==='other')?`\n     Left out (other line or company): ${m.skipped.filter(x=>x.why==='other').map(x=>x.text).join(' / ')}`:''}`);
  }
  console.log(`\n${known} messages already reviewed, drawn the same as before (not listed)`);
  if(args.includes('--save-reviewed'))fs.writeFileSync(SEEN,JSON.stringify([...new Set([...reviewed,...[...seen.values()].map(key)])].sort(),null,0)+'\n');
  if(self){await p.waitForFunction(()=>/^Self-test done/.test(document.getElementById('stProg')?.textContent||''),null,{timeout:240000});
    const s=await p.evaluate(()=>[document.getElementById('stProg').textContent,[...document.querySelectorAll('#stList li')].map(l=>l.textContent+(l.title?' | '+l.title:''))]);
    console.log('\n'+s[0]);flags.push(...s[1].map(x=>'self-test: '+x))}
  for(const e of errors)flags.push('page error: '+e);
  console.log(`\n${flags.length?'FLAGGED ('+flags.length+')\n- '+flags.join('\n- '):'NOTHING FLAGGED'}`);
  await b.close();process.exit(flags.length?1:0);
})().catch(e=>{console.error('CHECK COULD NOT RUN: '+e.message);process.exit(2)});
