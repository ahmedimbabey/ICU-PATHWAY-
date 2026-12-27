import { REAL } from './clips.js';
import { saveClips } from './offline.js';

// ---------- deterministic RNG + speckle texture ----------
function mulberry(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
const rng=mulberry(7);
const TS=512, tex=new Float32Array(TS*TS);
(function(){
  const raw=new Float32Array(TS*TS);
  for(let i=0;i<raw.length;i++) raw[i]=-Math.log(rng()+1e-6);
  const tmp=new Float32Array(TS*TS);
  for(let y=0;y<TS;y++)for(let x=0;x<TS;x++){let s=0;for(let k=-3;k<=3;k++)s+=raw[y*TS+((x+k)&511)];tmp[y*TS+x]=s/7}
  let mean=0;
  for(let y=0;y<TS;y++)for(let x=0;x<TS;x++){let s=0;for(let k=-1;k<=1;k++)s+=tmp[((y+k)&511)*TS+x];tex[y*TS+x]=s/3;mean+=s/3}
  mean/=TS*TS;
  for(let i=0;i<tex.length;i++){let v=tex[i]/(mean*2.0);v=v*v*1.1;tex[i]=v>1?1:v}
})();
function sp(x,d){return tex[((((d*44)|0)+8192)&511)*TS+((((x*44)|0)+8192)&511)]}
const sq=v=>v*v;
let ART=0; // fraction of a pixel's echo that is a smooth reverberation artifact (less speckled)

// ---------- air-bronchogram map (lung coordinates) ----------
const BMW=320, BMH=480, BMI=new Float32Array(BMW*BMH), BMID=new Uint8Array(BMW*BMH);
const BRONCH_LABEL={x:0,d:5};
(function(){
  const r=mulberry(42); let id=0;
  function stamp(x,d,b,sid){const cx=(x+4)*40, cy=d*40;
    for(let yy=-3;yy<=3;yy++)for(let xx=-3;xx<=3;xx++){const px=(cx+xx)|0, py=(cy+yy)|0; if(px<0||py<0||px>=BMW||py>=BMH)continue;
      const g=b*Math.exp(-(xx*xx+yy*yy)/3.2); const k=py*BMW+px; if(g>BMI[k]){BMI[k]=g;BMID[k]=sid}}}
  function branch(x,d,a,len,lvl,b){
    const x1=x+len*Math.sin(a), d1=d-len*Math.cos(a); const sid=(id++)%250+1;
    const n=Math.ceil(len/0.02);
    for(let i=0;i<=n;i++){const f=i/n; const wob=0.04*Math.sin(f*9+sid); stamp(x+(x1-x)*f+wob,d+(d1-d)*f,b,sid)}
    if(lvl===2&&BRONCH_LABEL.set!==true&&d1>4&&d1<6.5){BRONCH_LABEL.x=(x+x1)/2;BRONCH_LABEL.d=(d+d1)/2;BRONCH_LABEL.set=true}
    if(lvl<5){const s=0.35+r()*0.25; branch(x1,d1,a-s,len*0.72,lvl+1,b*0.88); branch(x1,d1,a+s*0.9,len*0.68,lvl+1,b*0.85)}
    else { for(let j=0;j<3;j++) stamp(x1+(r()-.5)*0.6,d1-r()*0.5,b*0.9,sid) }
  }
  branch(0.5,9.8,-0.12,2.4,1,1); branch(-1.8,9.9,0.25,2.0,1,0.9); branch(2.4,9.6,-0.35,1.8,1,0.85);
})();

// ---------- shared chest wall ----------
function wall(x,d){
  let v=0.06+0.3*sp(x,d);
  if(d<0.12) v+=0.55*sp(x*2,d*2);
  else if(d<0.45){v=0.04+0.14*sp(x,d); const f=sp(x*0.7,d*3.2+40); if(f>0.62)v+=0.45*(f-0.62)*3}
  const f1=0.5+0.04*Math.sin(x*1.4), f2=1.12+0.06*Math.sin(x*0.8+1);
  v+=(0.3*Math.exp(-sq((d-f1)/0.045))+0.24*Math.exp(-sq((d-f2)/0.05)))*(0.45+1.1*sp(x*0.35,f1*7));
  if(d>f1&&d<f2) v+=0.1*Math.sin(d*40+x*2)*sp(x*0.5,d);
  return v;
}

// ---------- lung-surface scene factory ----------
function makeLung(S){
  const dp=1.95, depth=S.depth||7, halfW=S.halfW||3, ribs=S.ribs||[-2.45,2.45];
  const bl=S.blines||[], bw=S.bw||0.11, amp=S.slideAmp||0;
  const P={slide:0,pulse:0,lp:null,ph:0,insp:0,t:0};
  return {depth,halfW,P,mx:S.mx??0.35,annotate:S.annotate,preset:S.preset||'LUNG',
    frame(t){P.t=t;P.ph=2*Math.PI*t/4;P.insp=Math.sin(P.ph);P.slide=amp*P.insp;
      P.pulse=S.pulse?0.035*Math.pow(Math.max(0,Math.sin(2*Math.PI*1.5*t)),4):0;
      P.lp=S.lungPoint?0.1+1.15*Math.sin(P.ph):null;},
    pix(x,d){
      for(let i=0;i<ribs.length;i++){const q=(x-ribs[i])/0.85;
        if(q>-1&&q<1){const s=1.45+0.32*q*q; if(d<s)return wall(x,d); if(d<s+0.14)return 0.8+0.2*sp(x*3,d*3); return 0.02+0.035*sp(x,d)}}
      let dpx=dp; if(S.irreg) dpx+=S.irreg*(Math.sin(x*6.1)*0.6+Math.sin(x*14.3+1.3)*0.4);
      if(d<dpx) return wall(x,d);
      let sl=P.slide, moving=amp>0;
      if(P.lp!==null&&x>P.lp){sl=0;moving=false}
      const dd=d-dpx, th=S.pth||0.1;
      if(dd<th){let v=0.62+0.4*Math.sin(Math.PI*dd/th);
        v*=moving?0.7+0.55*sp((x-sl)*4,d*4+5):0.93+0.1*sp(x*1.6,9);
        if(S.irreg) v*=sp(x*0.9,11.3)>0.3?1.05:0.4;
        return v+P.pulse*7;}
      const xl=x-sl;
      if(S.sub){for(let i=0;i<S.sub.length;i++){const c=S.sub[i];const rx=(xl-c.x)/c.w, ry=dd/c.h, e=rx*rx+ry*ry;
        if(e<1) return 0.12+0.34*sp(xl*1.3,d*1.3)+(e>0.72&&ry>0.4?0.3:0)}}
      if(S.consol){const C=S.consol, D=C.border(xl);
        if(d<D){let v=0.14+0.4*sp(xl*1.1,d);
          const ds=C.dyn?d-P.insp*0.12*(d-dp):d;
          const ix=((xl+4)*40)|0, iy=(ds*40)|0;
          if(ix>=0&&ix<BMW&&iy>=0&&iy<BMH){const k=iy*BMW+ix, bi=BMI[k];
            if(bi>0.05){const b=C.dyn?bi*(0.35+0.65*Math.max(0,Math.sin(P.ph+BMID[k]*0.07))):bi*C.stat;
              const bb=Math.min(1,b*(0.6+1.2*sp(xl*3,d*3))); if(0.15+0.85*bb>v)v=0.15+0.85*bb}}
          return v;}
        if(C.shred&&d<D+0.45){const f=sp(xl*2.3,d*2.6);return 0.08+(f>0.5?0.9*f:0.12*f)}
      }
      let b=0; const bwd=bw*(0.75+0.12*dd);
      for(let i=0;i<bl.length;i++){const q=(xl-bl[i])/bwd; if(q>-3&&q<3){const g=Math.exp(-q*q); if(g>b)b=g}}
      if(S.conf){const a0=S.conf[0],a1=S.conf[1];
        if(xl>a0-0.3&&xl<a1+0.3){const e=Math.min(1,(xl-a0+0.3)/0.3,(a1+0.3-xl)/0.3);const g=e*(0.5+0.22*sp(xl*1.5,0.5)+0.18*Math.sin(xl*15+1)+0.1*Math.sin(xl*37)); if(g>b)b=g}}
      let a=0;
      if(S.aLines){for(let k=2;k<=5;k++){const q=(d-k*dp)/(0.05+0.025*k); if(q>-3&&q<3)a+=Math.exp(-q*q)*Math.pow(0.6,k-2)} a*=S.aLines*Math.max(0,1-b*1.8)}
      const att=Math.exp(-dd*0.3);
      const bg=0.03+0.17*sp(xl*8,d*1.2+P.pulse*14)*att+(moving?0.26*Math.random()*(0.25+0.75*Math.abs(Math.cos(P.ph)))*att:0);
      const bv=b*(S.bAmp||0.8)*(1+0.1*Math.sin(P.t*9+xl*3))*(1-dd*0.02)*(0.93+0.07*Math.sin(d*48))*(0.88+0.24*sp(xl*0.3,d*0.6));
      const tot=bg+0.55*a+bv; ART=bv/(tot+1e-6); return tot;
    }};
}

// ---------- pleural effusion scene factory (coronal flank view) ----------
function makeEff(S){
  const depth=14, halfW=5, cd=9, R=4.8;
  const P={ph:0,insp:0,t:0,cx:3.3,xt:-0.4,reg:0};
  const parts=[]; const r=mulberry(9);
  for(let i=0;i<170;i++) parts.push({x:-4.6+r()*5.2,d:2.2+r()*9.5,p:r()*6.28,b:0.45+r()*0.45});
  const septa=[{a:3.6,c:1.3,x0:-4.8,x1:0.8},{a:8.4,c:0.9,x0:-4.6,x1:-0.6},{a:10.6,c:1.7,x0:-3.8,x1:-1.2}];
  const sc={depth,halfW,P,mx:-2.6,annotate:S.annotate,preset:'ABDO/PLEURA',
    frame(t){P.t=t;P.ph=2*Math.PI*t/4;P.insp=Math.sin(P.ph);P.cx=3.3+0.6*P.insp;P.xt=-0.4+0.9*P.insp},
    dc(x){return 6.4-0.7*Math.sin(P.ph-(x+5)*0.45)*Math.min(1,Math.max(0,(x+5)/3.5))},
    pix(x,d){
      P.reg=0;
      if(d<1.55) return wall(x,d);
      const pp=S.complex?0.32:0.1;
      if(d<1.55+pp) return S.complex?0.42+0.35*sp(x*3,d*3):0.75+0.25*sp(x*3,d*3);
      if(x<1.2&&d>12.3){const u=x+6, k=Math.floor(u/1.45), q=(u-k*1.45-0.72)/0.6;
        if(q>-1&&q<1){const s=12.35+0.25*q*q; if(d>=s){if(d<s+0.16)return 0.85+0.15*sp(x*3,d*3); return 0.02+0.02*sp(x,d)}}}
      const dx=x-P.cx, dy=d-cd; const s=dx<0?Math.sqrt(dx*dx+dy*dy)-R:d-(cd-R);
      const sgn=dx<0?s:-s;
      if(Math.abs(sgn)<0.2) return (0.45+0.55*Math.cos(Math.abs(sgn)/0.2*1.5))*(0.75+0.4*sp(x*2,d*2));
      if(sgn<0){ // liver
        const lx=x-P.insp*0.6;
        const v1=Math.hypot(lx-4.2,d-7.6), v2=Math.hypot(lx-2.5,d-11.2);
        if(v1<0.5||v2<0.65) return 0.03;
        if(v2<0.85) return 0.18+0.5*(1-Math.abs(v2-0.75)/0.1)*sp(x*3,d*3)+0.1;
        return 0.1+0.36*sp(lx,d);
      }
      const dc=this.dc(x), f=(P.xt-x)/(P.xt+5.2);
      if(f>0){const h=1.7*Math.pow(Math.min(1,f),0.6), e=Math.abs(d-dc);
        if(e<h){if(e>h-0.12)return 0.6; return 0.12+0.38*sp(x*1.2,(d-dc)*1.2+20)}}
      P.reg=4;
      if(!S.complex) return 0.012+0.03*sp(x,d);
      let v=0.04+0.08*sp(x+0.25*Math.sin(P.t*0.6),d+0.2*Math.cos(P.t*0.45));
      for(let i=0;i<septa.length;i++){const z=septa[i]; if(x>z.x0&&x<z.x1){const sd=z.a+0.35*Math.sin(x*z.c+P.t*0.9+i*2)+0.25*P.insp; if(Math.abs(d-sd)<0.055)v=0.62}}
      return v;
    },
    overlay(buf,toLow,gain){
      if(!S.complex) return;
      for(const q of parts){const x=q.x+0.35*Math.sin(P.t*0.5+q.p)+0.15*P.insp, d=q.d+0.5*Math.sin(P.t*0.7+q.p*1.7);
        this.pix(x,d); if(P.reg!==4) continue;
        const p=toLow(x,d,this); if(!p) continue;
        const c=q.b*gain*1.6;
        const i=p[1]*IW+p[0]; buf[i]+=c; if(p[0]+1<IW) buf[i+1]+=c; if(p[1]+1<IH) buf[i+IW]+=c*0.6;}
    }};
  return sc;
}

// ---------- venous compression scene (femoral vein, linear probe) ----------
function makeVein(dvt,annotate){
  const depth=4, halfW=2.2, P={c:0,pulse:0,t:0};
  return {depth,halfW,P,mx:0.45,annotate,preset:'VEIN',
    frame(t){P.t=t;const c=Math.sin(2*Math.PI*t/3);P.c=c>0?c*c:0;P.pulse=Math.pow(Math.max(0,Math.sin(2*Math.PI*1.5*t)),3)},
    sd(dt){return dt/(1+0.12*P.c)},
    pix(x,d){
      const dt=d*(1+0.12*P.c);
      const ar=0.33+0.035*P.pulse, ra=Math.hypot(x+0.7,dt-2.0);
      if(ra<ar) return 0.02+0.02*sp(x*2,dt*2); if(ra<ar+0.08) return 0.3+0.35*Math.sin((ra-ar)/0.08*Math.PI);
      const rx=0.52, ry=dvt?0.46*(1-0.08*P.c):Math.max(0.025,0.46*(1-0.97*P.c));
      const vx=(x-0.45)/rx, vy=(dt-2.15)/ry, e=vx*vx+vy*vy;
      if(e<1) return dvt?0.14+0.26*sp(x*2.2,dt*2.2):0.015;
      if(e<1.3&&ry>0.06) return 0.22+0.2*Math.sin((e-1)/0.3*Math.PI);
      if(e<1.6&&ry<=0.06) return 0.5;
      let v=wall(x,dt); if(dt>2.9) v+=0.4*Math.exp(-sq((dt-3.1-0.05*Math.sin(x))/0.05));
      if(dt>2.15&&Math.abs(x-0.45)<0.5&&!dvt) v*=1.25;
      return v;
    }};
}
const VEIN_OK=makeVein(false,(P,sc)=>[{x:-0.7,d:sc.sd(2.0),t:'Femoral artery',ox:-40,oy:-50},{x:0.45,d:sc.sd(2.15),t:'Vein collapses on compression',ox:-30,oy:70}]);

// ---------- the thirteen cases ----------
const dp=1.95;
const shredBorder=x=>5.0+0.6*Math.sin(x*1.3+0.4)+0.35*Math.sin(x*5.1+1)+0.25*Math.sin(x*11.7+2)+0.4*(sp(x*0.8,30)-0.45);
const CASES=[
 {id:'normal',group:'Pleural line & sliding',name:'Normal aerated lung',profile:'A-profile',lus:'LUS 0',mmode:'Seashore sign: still horizontal lines above the pleura, granular "sand" below it.',
  short:'Lung sliding with horizontal A-lines. This is the baseline every other pattern is compared against.',
  see:['Bat sign: two rib shadows with the bright pleural line about 0.5 cm deeper between them','Lung sliding: the pleural line shimmers back and forth with each breath','A-lines: horizontal copies of the pleural line at exact multiples of the skin-to-pleura distance'],
  means:['Normally aerated lung under the probe','Sliding rules out pneumothorax at this point','Anterior A-profile in acute dyspnea: think PE (scan for DVT), COPD or asthma, or posterior pneumonia (check the PLAPS point)'],
  pit:['A-lines also appear in pneumothorax; sliding is what makes this normal','Sliding is reduced by low tidal volume, apnea, hyperinflation and pleural adhesions'],
  scene:makeLung({slideAmp:0.35,aLines:1,annotate:P=>[
    {x:-2.45,d:5,t:'Rib shadow',ox:20,oy:34},{x:0.6,d:1.98,t:'Pleural line (sliding)',ox:14,oy:-34},
    {x:-0.9,d:3.9,t:'A-line',ox:-6,oy:-26},{x:0.9,d:5.85,t:'A-line',ox:10,oy:-26}]})},
 {id:'ptx',group:'Pleural line & sliding',name:'Pneumothorax',profile:"A'-profile",lus:'—',mmode:'Barcode (stratosphere) sign: horizontal lines through the whole depth, no sand.',
  short:'Air in the pleural space: no lung sliding, A-lines present, no B-lines and no lung pulse.',
  see:['Pleural line is static: no shimmer with breathing','A-lines persist (air reverberates the parietal pleura)','No B-lines and no lung pulse anywhere in the window'],
  means:["Absent sliding + A-lines = A'-profile; pneumothorax is likely, confirm with a lung point",'A single B-line or a lung pulse at this spot rules pneumothorax out there','Supine patient: scan the least dependent zone first (anterior, 3rd–4th intercostal space)'],
  pit:['Sliding is also abolished by ARDS, pleurodesis, apnea, mainstem intubation and large bullae','Use the M-mode to confirm, not to replace, the B-mode impression'],
  scene:makeLung({slideAmp:0,aLines:1.1,annotate:P=>[
    {x:0.6,d:1.98,t:'Static pleural line',ox:14,oy:-34},{x:-0.9,d:3.9,t:'A-line',ox:-6,oy:-26},{x:0.9,d:5.85,t:'A-line',ox:10,oy:-26},{x:2.45,d:5,t:'Rib shadow',ox:-30,oy:34}]})},
 {id:'lungpoint',group:'Pleural line & sliding',name:'Lung point',profile:'PTX, confirmed',lus:'—',mmode:'Alternating pattern: seashore when the lung touches the wall, barcode when it slips away.',
  short:'The edge of a pneumothorax: sliding lung slips in and out of view with each breath.',
  see:['One part of the pleural line slides, the other is static','The boundary moves laterally with breathing','M-mode cursor at the boundary switches between seashore and barcode'],
  means:['Specific (close to 100%) for pneumothorax','Location estimates size: anterior lung point = small, lateral or posterior = large','Look for it by sliding the probe laterally from the static zone'],
  pit:['Absent in complete lung collapse (no lung reaches the wall)','Do not mistake the edge of the heart or a rib for a lung point; use the M-mode'],
  scene:makeLung({slideAmp:0.35,aLines:1,lungPoint:true,mx:0.4,annotate:P=>[
    {x:P.lp,d:1.98,t:'Lung point',ox:-30,oy:-40},{x:-1.4,d:3.1,t:'Sliding lung',ox:-20,oy:50},{x:1.75,d:3.1,t:'No sliding (PTX)',ox:-60,oy:70}]})},
 {id:'lungpulse',group:'Pleural line & sliding',name:'Lung pulse',profile:'No sliding, no PTX',lus:'—',mmode:'Barcode-like background with vertical lines at the heart rate.',
  short:'No sliding, but the pleural line flickers with each heartbeat: lung is in contact with the wall but not ventilated.',
  see:['Pleural line does not slide with breathing','Subtle rhythmic flicker of the pleura at the heart rate','A-lines may persist'],
  means:['Rules out pneumothorax at this point','Classic after right mainstem intubation (left lung), apnea or early obstructive atelectasis','Check tube depth and bilateral ventilation'],
  pit:['Easy to miss at low gain; use M-mode and watch for vertical lines','Can coexist with minimal sliding in very low tidal volumes'],
  scene:makeLung({slideAmp:0,pulse:true,aLines:1,annotate:P=>[
    {x:0.6,d:1.98,t:'Pleura pulses with heartbeat',ox:-10,oy:-34},{x:-0.9,d:3.9,t:'A-line',ox:-6,oy:-26}]})},
 {id:'blines',group:'Interstitial',name:'Multiple B-lines',profile:'B-profile',lus:'LUS 1',mmode:'Seashore sign preserved (sliding present).',
  short:'Three or more B-lines per intercostal space with a smooth pleura: interstitial syndrome, often hydrostatic edema.',
  see:['B-lines: vertical, laser-like, hyperechoic lines from the pleura to the bottom of the screen','They do not fade, they erase A-lines and move with sliding','Pleural line is thin, smooth and slides normally'],
  means:['Bilateral anterior B-profile with sliding: cardiogenic pulmonary edema is most likely','Homogeneous, symmetric distribution favours hydrostatic over inflammatory causes','Count B-lines to follow response to diuresis or fluid removal'],
  pit:['One or two B-lines in lateral dependent zones can be normal','Sliding plus B-lines does not exclude pneumonia; look at the pleura and posterior zones'],
  scene:makeLung({slideAmp:0.3,blines:[-1.55,-0.7,0.15,0.95,1.65],bw:0.1,aLines:0.45,annotate:P=>[
    {x:0.15+P.slide,d:4.4,t:'B-line',ox:30,oy:-20},{x:-0.7+P.slide,d:5.6,t:'B-line',ox:-30,oy:30},{x:0.55,d:1.98,t:'Thin, smooth pleura',ox:10,oy:-34}]})},
 {id:'white',group:'Interstitial',name:'White lung (confluent B-lines)',profile:'B-profile, severe',lus:'LUS 2',mmode:'Seashore sign if sliding is preserved.',
  short:'B-lines merge into a bright white field over most of the pleural line: severe loss of aeration.',
  see:['Confluent B-lines covering more than half of the intercostal space','A-lines are erased under the white area','Sliding usually still visible'],
  means:['Severe interstitial or alveolar edema, ARDS, viral pneumonitis or contusion','LUS score 2 in this zone; sum the 12 zones to track aeration','Correlate with distribution: diffuse and symmetric vs patchy with spared areas'],
  pit:['Too much gain can make normal lung look white; lower the gain to check','Very close to the probe with a high-frequency linear probe, lines can look wider'],
  scene:makeLung({slideAmp:0.25,blines:[-1.65,1.75],conf:[-1.1,1.2],aLines:0.7,annotate:P=>[
    {x:0+P.slide,d:4.2,t:'Confluent B-lines',ox:24,oy:-24},{x:-1.65+P.slide,d:5.4,t:'Isolated B-line',ox:-20,oy:40}]})},
 {id:'ards',group:'Interstitial',name:'ARDS pattern',profile:"B'-profile",lus:'LUS 1–3',mmode:'Reduced or absent sand; lung pulse often seen.',
  short:'Patchy, non-homogeneous B-lines with spared areas, an irregular thick pleura, subpleural consolidations and reduced sliding.',
  see:['Thickened, irregular, fragmented pleural line','Small hypoechoic subpleural consolidations','B-lines next to spared areas that still show A-lines','Sliding reduced or absent'],
  means:['Typical of ARDS and inflammatory lung injury','Abolished sliding with B-lines (B\'-profile) suggests pneumonia in the BLUE protocol','LUS score helps judge recruitment with PEEP or prone positioning'],
  pit:['Do not call pneumothorax from absent sliding when B-lines are visible','Dependent posterior consolidations are usually present: always scan the back'],
  scene:makeLung({slideAmp:0.07,irreg:0.09,pth:0.17,blines:[-1.75,-0.95,1.25],sub:[{x:-0.95,w:0.42,h:0.55},{x:1.25,w:0.28,h:0.35}],conf:[1.55,2.0],aLines:0.9,bAmp:0.62,annotate:P=>[
    {x:-0.2,d:2.0,t:'Irregular thick pleura',ox:10,oy:-34},{x:-0.95,d:2.3,t:'Subpleural consolidation',ox:-40,oy:60},{x:0.25,d:3.9,t:'Spared area (A-line)',ox:-30,oy:60},{x:1.75,d:4.8,t:'B-lines',ox:16,oy:80}]})},
 {id:'consol',group:'Consolidation',name:'Lobar consolidation',profile:'C-profile / PLAPS',lus:'LUS 3',mmode:'Consolidated tissue moves with respiration; bright bronchogram dots flicker.',
  short:'Lung looks like liver (hepatization) with bright branching air bronchograms that move with inspiration.',
  see:['Tissue-like echotexture from the pleura to the bottom of the field','Dynamic air bronchograms: bright dots and branches that move or brighten on inspiration','Deep border not visible because the whole lobe is involved (translobar)'],
  means:['Dynamic air bronchograms strongly favour pneumonia over resorptive atelectasis','LUS score 3 in this zone','Look for a parapneumonic effusion in the same window'],
  pit:['A consolidated lower lobe can be mistaken for liver or spleen: find the diaphragm first','Absent bronchograms do not exclude pneumonia'],
  scene:makeLung({depth:10,halfW:3.6,ribs:[-3.0,3.0],slideAmp:0.2,consol:{border:()=>99,dyn:true},mx:-0.5,annotate:P=>[
    {x:-1.5+P.slide,d:4.0,t:'Tissue-like pattern',ox:-20,oy:-40},{x:BRONCH_LABEL.x+P.slide,d:BRONCH_LABEL.d,t:'Dynamic air bronchograms',ox:30,oy:-30},{x:-0.6,d:1.98,t:'Pleural line',ox:-30,oy:-30}]})},
 {id:'shred',group:'Consolidation',name:'Shred sign',profile:'C-profile / PLAPS',lus:'LUS 3',mmode:'Not used for this sign.',
  short:'A non-translobar consolidation whose deep border with aerated lung is irregular and shredded.',
  see:['Tissue-like area under the pleura','Irregular, fractal deep border against aerated lung','Comet-tail artefacts arising from the shredded border'],
  means:['Specific sign of consolidation (pneumonia, contusion, infarct)','Distinguishes lung consolidation from effusion, which has a regular deep border','Map its extent across zones to follow treatment'],
  pit:['A small subpleural shred can be missed with high depth; reduce depth for detail','Mirror image of the liver above the diaphragm can mimic consolidation'],
  scene:makeLung({depth:10,halfW:3.6,ribs:[-3.0,3.0],slideAmp:0.25,consol:{border:shredBorder,dyn:true,shred:true},blines:[-2.1,-0.8,0.6,1.9],bw:0.08,bAmp:0.45,mx:0.5,annotate:P=>[
    {x:0.2+P.slide,d:shredBorder(0.2)+0.15,t:'Shredded deep border',ox:30,oy:-46},{x:-1.6+P.slide,d:3.4,t:'Consolidated lung',ox:-10,oy:-34},{x:1.9+P.slide,d:8.2,t:'Aerated lung',ox:-60,oy:24}]})},
 {id:'atel',group:'Consolidation',name:'Obstructive atelectasis',profile:'C-profile',lus:'LUS 3',mmode:'No sand; vertical lung-pulse lines.',
  short:'Airless, homogeneous lung with static bronchograms, no sliding and a lung pulse, from an obstructed airway.',
  see:['Homogeneous tissue-like lung','Static air bronchograms: bright lines that do not move with breathing','No lung sliding; lung pulse may be visible'],
  means:['Suggests a mucus plug, clot or malpositioned tube','Look for volume loss: raised diaphragm, crowded bronchograms','Consider tube check, airway clearance or bronchoscopy'],
  pit:['Static bronchograms are also seen in some pneumonias; dynamic ones argue against atelectasis','Compressive atelectasis from a large effusion floats in fluid (see effusion)'],
  scene:makeLung({depth:10,halfW:3.6,ribs:[-3.0,3.0],slideAmp:0,pulse:true,consol:{border:()=>99,dyn:false,stat:0.75},mx:-0.5,annotate:P=>[
    {x:BRONCH_LABEL.x,d:BRONCH_LABEL.d,t:'Static air bronchograms',ox:30,oy:-30},{x:-0.6,d:1.98,t:'No sliding · lung pulse',ox:-30,oy:-30},{x:-1.5,d:4.0,t:'Homogeneous tissue',ox:-20,oy:-40}]})},
 {id:'eff',group:'Pleural fluid',name:'Simple pleural effusion',profile:'PLAPS',lus:'—',mmode:'Sinusoid sign: the lung line swings toward the chest wall with each breath.',
  short:'Anechoic fluid above the diaphragm, with a floating tongue of compressed lung and the spine visible through the fluid.',
  see:['Anechoic (black) space between parietal pleura and lung','Compressed lung floats and flaps in the fluid (jellyfish sign)','Spine sign: vertebral line continues above the diaphragm','Diaphragm and liver are the landmarks'],
  means:['Pleural effusion; anechoic fluid can be transudate or exudate','Volume estimate (Balik): mL ≈ 20 × interpleural distance in mm at the base, supine, end-expiration','An interpleural distance ≥15 mm is a common threshold for safe bedside drainage'],
  pit:['Ascites below the diaphragm is not pleural fluid: always identify the diaphragm','Anechoic does not mean transudate; tap if the cause is unclear'],
  scene:makeEff({complex:false,annotate:(P,sc)=>[
    {x:-1.4,d:3.4,t:'Anechoic pleural fluid',ox:20,oy:-30},{x:-3.4,d:sc.dc(-3.4),t:'Atelectatic lung (jellyfish)',ox:-10,oy:56},
    {x:P.cx-4.8*Math.cos(0.5),d:9-4.8*Math.sin(0.5),t:'Diaphragm',ox:30,oy:-10},{x:3.6,d:9,t:'Liver',ox:-20,oy:30},{x:-2.0,d:12.4,t:'Spine sign',ox:20,oy:-20}]})},
 {id:'complex',group:'Pleural fluid',name:'Complex septated effusion',profile:'PLAPS · exudate',lus:'—',mmode:'Sinusoid may be blunted by septations.',
  short:'Echogenic fluid with fibrin strands and swirling particles: an exudate such as empyema or hemothorax.',
  see:['Septations: thin bright strands that wave in the fluid','Swirling echogenic particles (plankton sign)','Thickened, irregular parietal pleura'],
  means:['Septated or echogenic effusions are almost always exudates','Think empyema, complicated parapneumonic effusion or hemothorax','Usually needs diagnostic tap and early drainage; septations may need fibrinolytics or surgery'],
  pit:['A clot or loculation can mimic consolidated lung; look for the flapping and the particles','Septations can make the fluid pocket smaller than it looks: map the safest window'],
  scene:makeEff({complex:true,annotate:(P,sc)=>[
    {x:-1.6,d:3.6+0.35*Math.sin(-1.6*1.3+P.t*0.9)+0.25*P.insp,t:'Septation',ox:24,oy:-34},{x:-2.4,d:9.6,t:'Swirling echoes (plankton)',ox:40,oy:30},
    {x:1.0,d:1.75,t:'Thickened pleura',ox:10,oy:30},{x:-3.4,d:sc.dc(-3.4),t:'Compressed lung',ox:-10,oy:56}]})},
 {id:'dvt',group:'BLUE adjunct',name:'Deep vein thrombosis',profile:'A-profile + DVT → PE',lus:'—',mmode:'Vein diameter stays the same while the probe compresses.',
  short:'Femoral vein that does not collapse under probe pressure and contains echogenic thrombus.',
  see:['Artery: round, pulsatile, does not compress','Normal vein collapses completely under gentle pressure','Here the vein stays round and is filled with grey thrombus'],
  means:['Non-compressible proximal vein = DVT','In the BLUE protocol, an anterior A-profile plus DVT points to pulmonary embolism (sens 81%, spec 99%)','Scan common femoral, femoral and popliteal veins on both legs'],
  pit:['Fresh thrombus can be nearly anechoic: compression, not echogenicity, makes the diagnosis','Compress the vein, not the artery; use the transverse view'],
  scene:makeVein(true,(P,sc)=>[{x:-0.7,d:sc.sd(2.0),t:'Femoral artery',ox:-40,oy:-50},{x:0.45,d:sc.sd(2.15),t:'Non-compressible vein, thrombus',ox:-40,oy:70}])},
];

// ---------- render geometry ----------
const IW=336, IH=288, SC=560/336, APEX=-84, R0=84, RMAX=R0+IH-5, TH=0.44, N=IW*IH, DN=RMAX-R0;
const LX=new Float32Array(N), LD=new Float32Array(N), MASK=new Uint8Array(N);
for(let y=0;y<IH;y++)for(let x=0;x<IW;x++){const dx=x+0.5-IW/2, dy=y+0.5-APEX, r=Math.hypot(dx,dy), th=Math.atan2(dx,dy), i=y*IW+x;
  if(Math.abs(th)<TH&&r>=R0&&r<=RMAX){MASK[i]=1;LX[i]=th/TH;LD[i]=(r-R0)/(RMAX-R0)}}
// screen-anchored speckle in beam (polar) coordinates: elongated along the arcs, like a real curvilinear probe
let TEXMEAN=0; for(let i=0;i<tex.length;i++) TEXMEAN+=tex[i]; TEXMEAN/=tex.length;
function spkAt(u,dn){return 0.3+0.7*tex[((((dn*470)|0)+3000)&511)*TS+((((u*170)|0)+3000)&511)]/TEXMEAN}
const SPK=new Float32Array(N), APOD=new Float32Array(N);
for(let i=0;i<N;i++) if(MASK[i]){SPK[i]=spkAt(LX[i],LD[i]); const a=Math.abs(LX[i]); APOD[i]=(1-0.38*a*a*a*a)*(a>0.97?(1-a)/0.03:1)}
const E=new Float32Array(N), T1=new Float32Array(N), PREV=new Float32Array(N); let FRESH=true;
const LOGK=Math.log(7);
function logc(v){return v<=0?0:Math.log(1+6*v)/LOGK}
function toLow(x,d,sc){const th=x/sc.halfW*TH, r=R0+d/sc.depth*(RMAX-R0); const px=Math.round(IW/2+r*Math.sin(th)), py=Math.round(APEX+r*Math.cos(th));
  return (px<0||py<0||px>=IW||py>=IH)?null:[px,py]}
function toScr(x,d,sc){const th=x/sc.halfW*TH, r=R0+d/sc.depth*(RMAX-R0); return [(IW/2+r*Math.sin(th))*SC,(APEX+r*Math.cos(th))*SC]}

const cvB=document.getElementById('cvB'), cvM=document.getElementById('cvM');
const cb=cvB.getContext('2d'), cm=cvM.getContext('2d');
const offB=document.createElement('canvas'); offB.width=IW; offB.height=IH; const ob=offB.getContext('2d');
const offM=document.createElement('canvas'); offM.width=IW; offM.height=IH; const om=offM.getContext('2d');
const imgB=ob.createImageData(IW,IH), bufB=new Uint32Array(imgB.data.buffer);
const imgM=om.createImageData(IW,IH), bufM=new Uint32Array(imgM.data.buffer);

const st={cur:0,t:0,playing:true,labels:true,mmode:true,gain:55,speed:1,mode:'lib',quiz:null};
try{const s=JSON.parse(localStorage.getItem('lus-sim')||'{}'); if(typeof s.labels==='boolean')st.labels=s.labels; if(typeof s.mmode==='boolean')st.mmode=s.mmode;}catch(e){}
if(window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches) st.playing=false;
function save(){try{localStorage.setItem('lus-sim',JSON.stringify({labels:st.labels,mmode:st.mmode}))}catch(e){}}

function gray(v){if(v<0)v=0;else if(v>1)v=1;v=Math.pow(v,1.35);const g=(v*255)|0, bl=Math.min(255,(v*262+2)|0);return 0xFF000000|(bl<<16)|(g<<8)|g}
function colVal(sc,y,G){const dn=y/DN; const e=sc.pix(sc.mx,dn*sc.depth), k=spkAt(sc.mx/sc.halfW,dn), m=k+(1-k)*ART*0.85; ART=0; const v=e*G*0.8*m*(0.9+0.2*dn)+(Math.random()-0.5)*0.03; return gray(logc(v))}

function renderFrame(advanceM){
  const sc=curScene(); sc.frame(st.t);
  const G=st.gain/55, D=sc.depth, H=sc.halfW;
  // 1) echogenicity x speckle (+ electronic noise)
  for(let i=0;i<N;i++){ if(!MASK[i]){E[i]=0;continue}
    const v=sc.pix(LX[i]*H,LD[i]*D); const m=SPK[i]+(1-SPK[i])*ART*0.85; ART=0;
    E[i]=v*G*0.8*m*(0.9+0.2*LD[i])+(Math.random()-0.5)*0.03}
  if(sc.overlay) sc.overlay(E,toLow,G*0.8);
  // 2) lateral point-spread blur that widens with depth
  for(let y=0;y<IH;y++){const o=y*IW, r=1+Math.round(2.2*y/IH), w=2*r+1; let acc=0;
    for(let x=-r;x<=r;x++) acc+=E[o+Math.min(IW-1,Math.max(0,x))];
    for(let x=0;x<IW;x++){T1[o+x]=acc/w; acc+=E[o+Math.min(IW-1,x+r+1)]-E[o+Math.max(0,x-r)]}}
  // 3) axial blur, log compression, apodization, frame persistence
  for(let i=0;i<N;i++){ if(!MASK[i]){bufB[i]=0xFF000000;continue}
    const up=i>=IW?T1[i-IW]:T1[i], dn=i+IW<N?T1[i+IW]:T1[i];
    let v=logc(0.25*up+0.5*T1[i]+0.25*dn)*APOD[i];
    v=FRESH?v:0.62*v+0.38*PREV[i]; PREV[i]=v; bufB[i]=gray(v)}
  FRESH=false;
  ob.putImageData(imgB,0,0);
  if(advanceM){
    for(let y=0;y<IH;y++){const o=y*IW; bufM.copyWithin(o,o+2,o+IW); const c=colVal(sc,y,G); bufM[o+IW-2]=c; bufM[o+IW-1]=c}
    om.putImageData(imgM,0,0);
  }
  drawB(sc); if(st.mmode) drawM(sc);
}
function txt(ctx,s,x,y,col,align){ctx.textAlign=align||'left';ctx.fillStyle=col;ctx.fillText(s,x,y)}
function drawB(sc){
  cb.imageSmoothingEnabled=true; cb.fillStyle='#000'; cb.fillRect(0,0,560,480); cb.drawImage(offB,0,0,IW*SC,IH*SC);
  cb.font='600 13px ui-monospace, Menlo, Consolas, monospace';
  txt(cb,st.mode==='quiz'?'UNKNOWN':(st.mode==='blue'&&st.viewLabel?st.viewLabel:sc.preset),12,22,'#C9D6DA'); txt(cb,'C5-2',12,40,'#7E9096');
  txt(cb,`D ${sc.depth.toFixed(1)} cm`,548,22,'#C9D6DA','right'); txt(cb,`G ${st.gain}%  FR 30`,548,40,'#7E9096','right');
  // orientation marker
  cb.fillStyle='#4FC1C9'; cb.beginPath(); cb.arc(IW*SC/2-140,22,5,0,6.29); cb.fill();
  // depth ticks
  cb.strokeStyle='#5C6E74'; cb.fillStyle='#7E9096'; cb.lineWidth=1; cb.font='11px ui-monospace, Menlo, Consolas, monospace';
  for(let k=0;k<=sc.depth;k++){const y=(APEX+R0+k/sc.depth*(RMAX-R0))*SC; cb.beginPath(); cb.moveTo(552,y); cb.lineTo(k%5===0?540:546,y); cb.stroke(); if(k%2===0&&k>0) txt(cb,String(k),536,y+4,'#7E9096','right')}
  if(st.mmode){const [x0,y0]=toScr(sc.mx,0,sc),[x1,y1]=toScr(sc.mx,sc.depth,sc);
    cb.setLineDash([4,5]); cb.strokeStyle='rgba(255,211,77,.75)'; cb.beginPath(); cb.moveTo(x0,y0); cb.lineTo(x1,y1); cb.stroke(); cb.setLineDash([])}
  if(!st.playing){cb.font='700 13px ui-monospace, Menlo, Consolas, monospace'; cb.fillStyle='#FFD34D'; cb.fillText('❚❚ FREEZE',12,468)}
  else {cb.font='12px ui-monospace, Menlo, Consolas, monospace'; txt(cb,fmt(st.t),12,468,'#7E9096')}
  if(st.labels&&(st.mode==='lib'||(st.mode==='blue'&&st.blue&&st.blue.done))&&sc.annotate){
    cb.font='600 13px system-ui, sans-serif';
    for(const a of sc.annotate(sc.P,sc)){const [x,y]=toScr(a.x,a.d,sc); const lx=x+a.ox, ly=y+a.oy;
      cb.strokeStyle='#FFD34D'; cb.lineWidth=1.3; cb.beginPath(); cb.moveTo(x,y); cb.lineTo(lx,ly); cb.stroke();
      cb.fillStyle='#FFD34D'; cb.beginPath(); cb.arc(x,y,3,0,6.29); cb.fill();
      const w=cb.measureText(a.t).width+12; let bx=lx-(a.ox<0?w:0); bx=Math.max(4,Math.min(556-w,bx)); const by=ly-(a.oy<0?20:0);
      cb.fillStyle='rgba(0,0,0,.72)'; cb.fillRect(bx,by,w,20); cb.fillStyle='#FFD34D'; cb.textAlign='left'; cb.fillText(a.t,bx+6,by+14)}
  }
}
function fmt(t){const s=Math.floor(t);return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`}
function drawM(sc){
  cm.imageSmoothingEnabled=true; cm.fillStyle='#000'; cm.fillRect(0,0,560,480); cm.drawImage(offM,0,0,IW*SC,IH*SC);
  cm.font='600 13px ui-monospace, Menlo, Consolas, monospace'; txt(cm,'M-MODE',12,22,'#C9D6DA'); txt(cm,'sweep '+(IW/60).toFixed(1)+' s',548,22,'#7E9096','right');
  cm.strokeStyle='#5C6E74'; cm.font='11px ui-monospace, Menlo, Consolas, monospace';
  for(let k=0;k<=sc.depth;k++){const y=k/sc.depth*DN*SC; cm.beginPath(); cm.moveTo(0,y); cm.lineTo(k%5===0?12:6,y); cm.stroke()}
  for(let s=0;s<5;s++){const x=560-s*120; cm.beginPath(); cm.moveTo(x,472); cm.lineTo(x,480); cm.stroke()}
}

// ---------- loop ----------
let last=performance.now(), acc=0;
function loop(now){const dt=Math.min(100,now-last); last=now; acc+=dt;
  if(acc>=33){ if(st.playing&&!st.showReal){st.t+=acc/1000*st.speed; renderFrame(true)} acc=0 }
  requestAnimationFrame(loop)}

function resetM(){bufM.fill(0xFF000000); FRESH=true; const sc=curScene(); // prefill a full sweep so the trace is complete at rest
  const t0=st.t; for(let k=0;k<IW/2;k++){st.t=t0-(IW/2-k)*0.033*st.speed; sc.frame(st.t);
    const G=st.gain/55; for(let y=0;y<IH;y++){const o=y*IW; bufM.copyWithin(o,o+2,o+IW); const c=colVal(sc,y,G); bufM[o+IW-2]=c; bufM[o+IW-1]=c}}
  st.t=t0; om.putImageData(imgM,0,0)}

// ---------- UI ----------
const nav=document.getElementById('nav'), info=document.getElementById('info');
function buildNav(){nav.innerHTML=''; let g='';
  CASES.forEach((c,i)=>{ if(c.group!==g){g=c.group; const h=document.createElement('div'); h.className='grp'; h.textContent=g; nav.appendChild(h)}
    const b=document.createElement('button'); b.className='item'; b.id='nav-'+c.id; b.innerHTML=`<span>${c.name}</span>${REAL[c.id]?'<span class="rc" title="Has real clip">REAL</span>':''}<span class="n">${String(i+1).padStart(2,'0')}</span>`;
    b.addEventListener('click',()=>select(i)); nav.appendChild(b)})}
function li(a){return a.map(s=>`<li>${s}</li>`).join('')}
function showInfo(){const c=CASES[st.cur];
  info.className='panel';
  info.innerHTML=`<div class="ptitle"><h2>${c.name}</h2><span class="chip acc">${c.profile}</span>${c.lus!=='—'?`<span class="chip">${c.lus}</span>`:''}</div>
  <p class="short">${c.short}</p>
  <div class="cols"><div><h3>What you see</h3><ul>${li(c.see)}</ul></div><div><h3>What it means</h3><ul>${li(c.means)}</ul></div><div class="pit"><h3>Pitfalls</h3><ul>${li(c.pit)}</ul></div></div>
  <div class="mm"><b>M-mode:</b> ${c.mmode}</div>${REAL[c.id]?`<div><h3 style="font:700 12px var(--f-mono);letter-spacing:.1em;text-transform:uppercase;color:var(--muted);margin:0 0 6px">Real clips</h3><ul class="reallist">${REAL[c.id].map(r=>`<li>${r.cap} · ${creditHTML(r)}</li>`).join('')}</ul></div>`:''}`}
function select(i){st.cur=i; st.view=null; st.t=0; document.querySelectorAll('.item').forEach((b,k)=>b.setAttribute('aria-current',k===i?'true':'false'));
  st.realIdx=0; resetM(); renderFrame(false); if(st.mode==='lib') showInfo(); applySrc()}

// quiz
function newQ(){const prev=st.quiz?st.quiz.ans:-1; let a; do{a=Math.floor(Math.random()*CASES.length)}while(a===prev);
  const opts=new Set([a]); while(opts.size<4) opts.add(Math.floor(Math.random()*CASES.length));
  const arr=[...opts].sort(()=>Math.random()-0.5);
  st.quiz={...(st.quiz||{score:0,total:0}),ans:a,opts:arr,done:false}; st.cur=a; st.view=null; st.t=Math.random()*4;
  const rl=REAL[CASES[a].id]; st.realIdx=rl?Math.floor(Math.random()*rl.length):0; if(rl) st.srcPref=Math.random()<0.6?'real':'sim';
  resetM(); renderFrame(false); showQuiz(); applySrc()}
function showQuiz(){const q=st.quiz;
  info.className='panel quiz';
  let h=`<div class="qbar"><h2 class="ptitle" style="margin:0"><span style="font-family:var(--f-display);font-size:22px;font-weight:700">What is the main finding in this clip?</span></h2><span class="score">Score ${q.score} / ${q.total}</span></div>
  <p class="short" style="color:var(--muted)">Watch at least one full breath. Use the M-mode and Freeze if you need to.</p><div class="opts">`;
  q.opts.forEach((o,k)=>{let cls=''; if(q.done){ if(o===q.ans)cls='ok'; else if(o===q.pick)cls='no'}
    h+=`<button id="opt-${k}" class="${cls}" ${q.done?'disabled':''} data-o="${o}">${CASES[o].name}</button>`});
  h+='</div>';
  if(q.done){const c=CASES[q.ans]; h+=`<div class="fb"><strong>${q.pick===q.ans?'Correct.':'Not quite.'} ${c.name}</strong><p>${c.short}</p><p class="mm" style="margin-top:6px"><b>Key sign:</b> ${c.see[0]}. <b>M-mode:</b> ${c.mmode}</p></div>
   <div><button class="primary" id="btnNext">Next clip</button></div>`}
  info.innerHTML=h;
  info.querySelectorAll('.opts button').forEach(b=>b.addEventListener('click',()=>{q.pick=+b.dataset.o; q.done=true; q.total++; if(q.pick===q.ans)q.score++; showQuiz(); applySrc()}));
  const n=document.getElementById('btnNext'); if(n) n.addEventListener('click',newQ)}

function setMode(m){st.mode=m; for(const k of ['lib','blue','quiz']) document.getElementById('tab-'+k).setAttribute('aria-selected',m===k);
  nav.hidden=(m!=='lib'); document.querySelector('.layout').style.gridTemplateColumns=m!=='lib'?'minmax(0,1fr)':'';
  document.getElementById('btnLabels').disabled=(m==='quiz');
  if(m==='quiz') newQ(); else if(m==='blue') blueNew(); else select(st.cur)}
document.getElementById('tab-blue').addEventListener('click',()=>setMode('blue'));
document.getElementById('tab-lib').addEventListener('click',()=>setMode('lib'));
document.getElementById('tab-quiz').addEventListener('click',()=>setMode('quiz'));

const bF=document.getElementById('btnFreeze'), bL=document.getElementById('btnLabels'), bM=document.getElementById('btnM');
function syncBtns(){bF.setAttribute('aria-pressed',!st.playing); bF.textContent=st.playing?'Freeze':'Unfreeze';
  bL.setAttribute('aria-pressed',st.labels); bM.setAttribute('aria-pressed',st.mmode);
  cvM.hidden=!st.mmode; document.getElementById('screens').classList.toggle('single',!st.mmode)}
bF.addEventListener('click',()=>{st.playing=!st.playing; syncBtns(); if(st.showReal){st.playing?vid.play().catch(()=>{}):vid.pause()} else renderFrame(false)});
bL.addEventListener('click',()=>{st.labels=!st.labels; save(); syncBtns(); renderFrame(false)});
bM.addEventListener('click',()=>{st.mmode=!st.mmode; save(); syncBtns(); renderFrame(false)});
document.getElementById('gain').addEventListener('input',e=>{st.gain=+e.target.value; document.getElementById('gainV').textContent=st.gain; if(!st.playing)renderFrame(false)});
document.getElementById('speed').addEventListener('change',e=>{st.speed=+e.target.value; vid.playbackRate=st.speed});
document.addEventListener('keydown',e=>{if(e.target.tagName==='INPUT'||e.target.tagName==='SELECT')return;
  if(e.key===' '){if(e.target.closest('button,a,summary,[role=button]'))return; e.preventDefault(); bF.click()} else if(st.mode==='lib'&&(e.key==='ArrowDown'||e.key==='ArrowUp')&&document.activeElement.classList.contains('item')){e.preventDefault(); const i=(st.cur+(e.key==='ArrowDown'?1:CASES.length-1))%CASES.length; select(i); document.getElementById('nav-'+CASES[i].id).focus()}});

// ---------- real clips ----------
const vid=document.getElementById('vid'), realwrap=document.getElementById('realwrap'), srcbar=document.getElementById('srcbar'), credit=document.getElementById('credit'), clipPick=document.getElementById('clipPick');
st.srcPref='sim'; st.realIdx=0; st.showReal=false;
function esc(t){return String(t).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
function creditHTML(r){return `${esc(r.author)}, <a href="${r.page}" target="_blank" rel="noopener">${esc(r.source)}</a> · <a href="${r.licUrl}" target="_blank" rel="noopener">${esc(r.lic)}</a>`}
function curId(){if(st.mode==='blue'&&st.blue){return BLUE_CASES[st.blue.ci].pts[st.blue.cur]} return CASES[st.cur].id}
function applySrc(){
  const list=REAL[curId()]||[]; srcbar.hidden=list.length===0;
  const show=list.length>0&&st.srcPref==='real'; st.showReal=show;
  document.getElementById('src-sim').setAttribute('aria-pressed',!show); document.getElementById('src-real').setAttribute('aria-pressed',show);
  realwrap.hidden=!show; document.getElementById('screens').hidden=show;
  for(const id of ['btnLabels','btnM','gain']) document.getElementById(id).disabled=show||(id==='btnLabels'&&st.mode==='quiz');
  clipPick.hidden=!show||list.length<2;
  clipPick.innerHTML=list.length>1?list.map((r,k)=>`<button data-k="${k}" aria-pressed="${k===st.realIdx}">Clip ${k+1}</button>`).join(''):'';
  clipPick.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>{st.realIdx=+b.dataset.k; applySrc()}));
  const hide=(st.mode==='quiz'&&!st.quiz.done)||(st.mode==='blue'&&!st.blue.done);
  document.getElementById('srcNote').textContent=list.length?(show?'De-identified patient recording':`${list.length} real clip${list.length>1?'s':''} available`):'';
  if(!show){vid.pause(); return}
  const r=list[Math.min(st.realIdx,list.length-1)];
  if(!vid.src.endsWith(r.src)){vid.src=r.src}
  vid.playbackRate=st.speed; vid.setAttribute('aria-label',hide?'Real ultrasound clip':'Real ultrasound clip: '+r.cap);
  if(st.playing) vid.play().catch(()=>{}); else vid.pause();
  credit.innerHTML=hide?'Source and caption are shown after you answer.':`<b>${esc(r.cap)}.</b> ${creditHTML(r)}. Cropped and re-encoded.`;
}
document.getElementById('src-sim').addEventListener('click',()=>{st.srcPref='sim'; applySrc(); resetM(); renderFrame(false)});
document.getElementById('src-real').addEventListener('click',()=>{st.srcPref='real'; applySrc()});

// ---------- BLUE protocol ----------
function curScene(){return st.view||CASES[st.cur].scene}
const byId=id=>id==='vein'?VEIN_OK:CASES.find(c=>c.id===id).scene;
const POINTS=[
 {k:'rU',name:'R upper BLUE',x:84,y:92},{k:'lU',name:'L upper BLUE',x:156,y:92},
 {k:'rL',name:'R lower BLUE',x:80,y:148},{k:'lL',name:'L lower BLUE',x:160,y:148},
 {k:'rP',name:'R PLAPS',x:38,y:186},{k:'lP',name:'L PLAPS',x:202,y:186},
 {k:'veins',name:'Leg veins',x:120,y:300}];
const N_=(u,l)=>({rU:u,lU:u,rL:l||u,lL:l||u});
const DX={edema:'Pulmonary edema',pneu:'Pneumonia',pe:'Pulmonary embolism',copd:'COPD / asthma exacerbation',ptx:'Pneumothorax'};
const BLUE_CASES=[
 {dx:'edema',profile:'B-profile',path:['t-slide','t-B'],vig:'74-year-old with ischemic cardiomyopathy. Orthopnea overnight, bilateral crackles, BP 172/96, SpO₂ 86% on 6 L/min.',
  pts:{...N_('blines'),rP:'blines',lP:'blines',veins:'vein'},why:'Lung sliding with bilateral anterior B-lines is a B-profile, which points to hemodynamic pulmonary edema.'},
 {dx:'pneu',profile:"B'-profile",path:['t-noslide','t-Bp'],vig:'58-year-old, four days of fever and cough, now intubated. PaO₂/FiO₂ 140, bilateral infiltrates.',
  pts:{...N_('ards'),rP:'consol',lP:'shred',veins:'vein'},why:"Anterior B-lines with abolished sliding is a B'-profile. Inflammatory exudate glues the pleura, so this points to pneumonia rather than edema."},
 {dx:'pneu',profile:'A/B-profile',path:['t-slide','t-AB'],vig:'45-year-old, fever and productive cough for three days, left-sided crackles, SpO₂ 89% on air.',
  pts:{rU:'normal',rL:'normal',lU:'blines',lL:'blines',rP:'normal',lP:'shred',veins:'vein'},why:'One side shows A-lines and the other B-lines. This asymmetric A/B-profile points to pneumonia.'},
 {dx:'pneu',profile:'C-profile',path:['t-slide','t-C'],vig:'80-year-old, witnessed aspiration after a stroke. Fever 38.6 °C, SpO₂ 88% on 4 L/min.',
  pts:{rU:'normal',rL:'consol',lU:'normal',lL:'normal',rP:'consol',lP:'normal',veins:'vein'},why:'An anterior consolidation is a C-profile, which points to pneumonia whatever the other zones show.'},
 {dx:'pe',profile:'A-profile + DVT',path:['t-slide','t-A','t-dvt'],vig:'52-year-old, day 6 after hip replacement. Sudden dyspnea, HR 118, SpO₂ 87%, chest X-ray clear.',
  pts:{...N_('normal'),rP:'normal',lP:'normal',veins:'dvt'},why:'Normal anterior lung (A-profile) with a non-compressible femoral vein points to pulmonary embolism.'},
 {dx:'pneu',profile:'A-profile + PLAPS',path:['t-slide','t-A','t-nodvt','t-plaps'],vig:'70-year-old, fever 38.9 °C and dyspnea for two days, dull to percussion at the right base.',
  pts:{...N_('normal'),rP:'eff',lP:'normal',veins:'vein'},why:'The anterior zones are normal and the veins compress, but the PLAPS point shows fluid and consolidation. A-profile + PLAPS points to pneumonia.'},
 {dx:'copd',profile:'Nude profile',path:['t-slide','t-A','t-nodvt','t-noplaps'],vig:'67-year-old with known COPD. Wheeze, prolonged expiration, PaCO₂ 62 mmHg, afebrile.',
  pts:{...N_('normal'),rP:'normal',lP:'normal',veins:'vein'},why:'A-profile everywhere, compressible veins and no PLAPS (the nude profile) points to COPD or asthma.'},
 {dx:'ptx',profile:"A'-profile + lung point",path:['t-noslide','t-Ap','t-lp'],vig:'34-year-old ventilated after blunt chest trauma. Sudden rise in plateau pressure, SpO₂ falls to 82%.',
  pts:{rU:'ptx',rL:'lungpoint',lU:'normal',lL:'normal',rP:'normal',lP:'normal',veins:'vein'},why:"No sliding with A-lines at the right upper point (A'-profile), and a lung point lower down, confirms pneumothorax."},
];
const TREE=`<div class="tree"><h3>BLUE protocol decision tree</h3>
 <div class="tcol"><div class="tnode" id="t-slide">Anterior lung sliding present</div>
  <div class="trow" id="t-B"><span class="tp">B-profile</span><span>→</span><span class="tr">Pulmonary edema</span><span class="ac">sens 97 · spec 95</span></div>
  <div class="trow" id="t-AB"><span class="tp">A/B-profile</span><span>→</span><span class="tr">Pneumonia</span></div>
  <div class="trow" id="t-C"><span class="tp">C-profile</span><span>→</span><span class="tr">Pneumonia</span></div>
  <div class="trow" id="t-A"><span class="tp">A-profile</span><span>→</span><span>scan leg veins</span></div>
  <div class="tsub"><div class="trow" id="t-dvt"><span class="tp">DVT</span><span>→</span><span class="tr">Pulmonary embolism</span><span class="ac">sens 81 · spec 99</span></div>
   <div class="trow" id="t-nodvt"><span class="tp">No DVT</span><span>→</span><span>check PLAPS point</span></div>
   <div class="tsub"><div class="trow" id="t-plaps"><span class="tp">PLAPS</span><span>→</span><span class="tr">Pneumonia</span></div>
    <div class="trow" id="t-noplaps"><span class="tp">No PLAPS</span><span>→</span><span class="tr">COPD / asthma</span><span class="ac">sens 89 · spec 97</span></div></div></div></div>
 <div class="tcol"><div class="tnode" id="t-noslide">Anterior lung sliding abolished</div>
  <div class="trow" id="t-Bp"><span class="tp">B'-profile</span><span>→</span><span class="tr">Pneumonia</span></div>
  <div class="trow" id="t-Ap"><span class="tp">A'-profile</span><span>→</span><span>search for lung point</span></div>
  <div class="tsub"><div class="trow" id="t-lp"><span class="tp">Lung point</span><span>→</span><span class="tr">Pneumothorax</span><span class="ac">sens 81 · spec 100</span></div>
   <div class="trow" id="t-nolp"><span class="tp">No lung point</span><span>→</span><span>other imaging needed</span></div></div>
  <p class="seenlog">All pneumonia profiles together: sens 89 · spec 94. Overall accuracy 90.5% in the original study (Lichtenstein &amp; Mezière, Chest 2008). The protocol is for acute respiratory failure in a spontaneously breathing patient; use it with care in ventilated patients.</p>
  <details class="where"><summary>Where the points are</summary><ul>
   <li><b>Upper BLUE point:</b> place both hands on the chest, upper little finger under the clavicle, fingertips at the midline; the point is between the 3rd and 4th finger of the upper hand.</li>
   <li><b>Lower BLUE point:</b> middle of the palm of the lower hand.</li>
   <li><b>PLAPS point:</b> continue the lower BLUE point horizontally to the posterior axillary line, as far back as the supine patient allows.</li>
   <li><b>Veins:</b> compression of the common femoral, femoral and popliteal veins, both legs.</li></ul></details></div></div>`;
function chestSVG(b){const pts=POINTS.map(p=>{const cls=['pt',b.seen.has(p.k)?'seen':'',b.cur===p.k?'cur':''].join(' ');
  const short=p.k==='veins'?'V':p.k[1]==='U'?'1':p.k[1]==='L'?'2':'P';
  const lab=p.k==='veins'?`<text x="${p.x+66}" y="${p.y+4}">Leg veins</text>`:'';
  return `<g class="${cls}" id="pt-${p.k}" tabindex="0" role="button" aria-label="Scan ${p.name}" data-k="${p.k}"><circle cx="${p.x}" cy="${p.y}" r="12"></circle><text class="k" x="${p.x}" y="${p.y+4}" text-anchor="middle">${short}</text>${lab}</g>`}).join('');
  return `<svg viewBox="0 0 240 330" aria-label="Chest scan points"><path class="torso" d="M62 44 Q120 26 178 44 L214 70 Q224 160 206 262 L34 262 Q16 160 26 70 Z"/>
  <path class="bone" d="M70 58 Q95 66 116 60 M124 60 Q145 66 170 58 M120 62 L120 170"/>
  <path class="torso" d="M60 262 L72 330 L112 330 L116 262 Z M124 262 L128 330 L168 330 L180 262 Z"/>
  <text class="side" x="22" y="40">R</text><text class="side" x="210" y="40">L</text>${pts}</svg>`}
function blueNew(){const prev=st.blue?st.blue.ci:-1; let ci; do{ci=Math.floor(Math.random()*BLUE_CASES.length)}while(ci===prev);
  st.blue={score:st.blue?st.blue.score:0,total:st.blue?st.blue.total:0,ci,seen:new Set(),cur:null,done:false,pick:null};
  blueScan('rU',false)}
function blueScan(k,focus){const b=st.blue, c=BLUE_CASES[b.ci]; b.cur=k; b.seen.add(k);
  st.view=byId(c.pts[k]); st.viewLabel=POINTS.find(p=>p.k===k).name.toUpperCase(); st.t=Math.random()*4;
  st.realIdx=0; resetM(); renderFrame(false); showBlue(); applySrc(); if(focus){const el=document.getElementById('pt-'+k); if(el) el.focus()}}
function showBlue(){const b=st.blue, c=BLUE_CASES[b.ci];
  const seen=POINTS.filter(p=>b.seen.has(p.k)).map(p=>p.name).join(', ');
  let h=`<div class="qbar"><h2 style="margin:0;font-family:var(--f-display);font-size:22px;font-weight:700">BLUE protocol case</h2><span class="score">Score ${b.score} / ${b.total}</span></div>
  <div class="bgrid"><div class="chest">${chestSVG(b)}<p class="seenlog" style="text-align:center">Select a point to scan it. Patient's right is on your left.</p></div>
  <div class="bcase"><div class="vign"><span class="chip acc">Acute respiratory failure</span><p>${c.vig}</p></div>
   <p class="seenlog"><b>Scanned:</b> ${seen}. ${b.seen.size<7&&!b.done?'Scan both sides anteriorly first; add the veins and PLAPS points if the anterior profile is A.':''}</p>
   <h3>Your diagnosis</h3><div class="opts five">`;
  Object.keys(DX).forEach(k=>{let cls=''; if(b.done){if(k===c.dx)cls='ok'; else if(k===b.pick)cls='no'}
    h+=`<button id="dx-${k}" class="${cls}" data-k="${k}" ${b.done?'disabled':''}>${DX[k]}</button>`});
  h+='</div>';
  if(b.done) h+=`<div class="fb"><strong>${b.pick===c.dx?'Correct.':'Not quite.'} ${c.profile} → ${DX[c.dx]}</strong><p>${c.why}</p><p class="mm" style="margin-top:6px">Labels are now on. Revisit any point to review the findings.</p></div>
   <div><button class="primary" id="btnNextBlue">Next patient</button></div>`;
  h+='</div></div>'+TREE;
  info.className='panel'; info.innerHTML=h;
  if(b.done) c.path.forEach(id=>{const el=document.getElementById(id); if(el) el.classList.add('on')});
  info.querySelectorAll('.pt').forEach(g=>{g.addEventListener('click',()=>blueScan(g.dataset.k,true));
    g.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault(); blueScan(g.dataset.k,true)}})});
  info.querySelectorAll('.opts button').forEach(x=>x.addEventListener('click',()=>{b.pick=x.dataset.k; b.done=true; b.total++; if(b.pick===c.dx)b.score++; showBlue(); renderFrame(false); applySrc()}));
  const n=document.getElementById('btnNextBlue'); if(n) n.addEventListener('click',blueNew)}

buildNav(); syncBtns(); st.t=1.0; select(0); st.t=1.0; renderFrame(false);
requestAnimationFrame(loop);

saveClips(document.getElementById('offlineNote'));
