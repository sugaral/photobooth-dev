"use strict";

// Anchor the asynchronous landmark result to the exact frame that produced it.
// Between detections measure motion on each new camera frame, never on a timer.
(function () {
  const probe = document.createElement('canvas');
  const probeCtx = probe.getContext('2d', {willReadFrequently: true});
  const sample = document.createElement('canvas');
  const sampleCtx = sample.getContext('2d', {willReadFrequently: true});
  const empty = () => ({faces: [], detected: false, lastSeen: 0, error: ''});
  let state = empty(), callback, running = false, paused = false;
  let generation = 0, timer = 0, controller, anchor, lastSample;
  let requestTime = -1, lastVideo = null;
  const stats = { requests:0, detections:0, motionFrames:0, rejected:0, latency:0, age:0 };
  const now = () => performance.now();
  const maxAge = 215;
  const mediaTime = v => v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality().totalVideoFrames || v.currentTime : v.currentTime;
  function luma(video, frame) {
    const w = video.videoWidth > 960 ? 144 : 112, h = Math.round(w * video.videoHeight / video.videoWidth);
    const time = mediaTime(video);
    // A decoded-frame counter can advance before the browser presents the
    // frame. Never substitute another bitmap when a specific image is given.
    if (!frame && lastSample && lastVideo === video && lastSample.time === time && lastSample.w === w && lastSample.h === h) return lastSample;
    if (probe.width !== w || probe.height !== h) {
      probe.width = w;
      probe.height = h;
      probeCtx.imageSmoothingQuality='medium';
    }
    probeCtx.drawImage(frame || video,0,0,w,h);
    const pixels = probeCtx.getImageData(0,0,w,h).data;
    const data = new Uint8Array(w*h);
    for (let i=0,j=0;i<data.length;i++,j+=4) data[i] = (77*pixels[j]+150*pixels[j+1]+29*pixels[j+2])>>8;
    lastVideo = video;
    return lastSample = {w,h,time,data};
  }
  // Block matching in video pixels. A coarse search handles a quick turn,
  // then separate eye patches estimate the roll and apparent size change.
  function motion(a,b,cx,cy,rx,ry,range,step,priorX=0,priorY=0) {
    const w=a.w,h=a.h,src=a.data,dst=b.data;
    cx=Math.round(cx); cy=Math.round(cy);
    const x1=Math.max(0,cx-rx),x2=Math.min(w-1,cx+rx);
    const y1=Math.max(0,cy-ry),y2=Math.min(h-1,cy+ry);
    function cost(dx,dy) {
      if (x1+dx<0 || x2+dx>=w || y1+dy<0 || y2+dy>=h || x1>=x2 || y1>=y2) return 255;
      let sum=0,n=0,delta=dy*w+dx;
      for(let y=y1;y<=y2;y+=step) for(let i=y*w+x1,end=y*w+x2;i<=end;i+=step){
        sum+=Math.abs(src[i]-dst[i+delta]);n++;
      }
      return sum/n;
    }
    let dx=Math.round(priorX),dy=Math.round(priorY),err=cost(dx,dy);
    function check(x,y){ const e=cost(x,y);if(e<err){dx=x;dy=y;err=e;} }
    if(err>1.3) {
      const spread=range>6 && rx>=8 ? 2 : 1;
      const u=dx,v=dy,r=Math.ceil(range/spread)*spread;
      // Always include zero vertical motion. With a small face, skipping
      // the correct row by even one sample can jump from an eye to a brow.
      for(let x=u-r;x<=u+r;x++)check(x,v);
      for(let y=v-r;y<=v+r;y+=spread)for(let x=u-r;x<=u+r;x+=spread)check(x,y);
      const bx=dx,by=dy;
      for(let y=by-1;y<=by+1;y++) for(let x=bx-1;x<=bx+1;x++) check(x,y);
    }
    const sub=(p,q)=>Math.max(-.5,Math.min(.5,(p-q)*.5/Math.max(1,p+q-2*err)));
    return err<1 ? [dx,dy,err] : [dx+sub(cost(dx-1,dy),cost(dx+1,dy)),dy+sub(cost(dx,dy-1),cost(dx,dy+1)),err];
  }
  // If translation alone leaves a large residual, verify an in-plane turn
  // on the full facial patch. Compare pixel values with bilinear sampling.
  function refit(a,b,x,y,fw,fh,tx,ty){
    const w=a.w,h=a.h,src=a.data,dst=b.data;
    const left=Math.round(x-fw*.31),right=Math.round(x+fw*.31);
    const top=Math.round(y-fh*.30),bottom=Math.round(y+fh*.30);
    if(left<0||top<0||right>=w||bottom>=h)return null;
    const step=Math.max(1,Math.round(fw/14));
    function score(dx,dy,c,s){
      let err=0,n=0;
      for(let j=top;j<=bottom;j+=step)for(let i=left;i<=right;i+=step){
        const u=x+dx+c*(i-x)-s*(j-y),v=y+dy+s*(i-x)+c*(j-y);
        if(u<0||u>=w-1||v<0||v>=h-1)return 255;
        const k=(v|0)*w+(u|0),fx=u-(u|0),fy=v-(v|0);
        const l=(1-fx)*dst[k]+fx*dst[k+1],r=(1-fx)*dst[k+w]+fx*dst[k+w+1];
        err+=Math.abs(src[j*w+i]-l*(1-fy)-r*fy);
        n++;
      }
      return err/n;
    }
    const baseline=score(tx,ty,1,0);
    if(baseline<5)return null;
    let best=baseline,dx=tx,dy=ty,angle=0,scale=1;
    for(const phi of [-.32,-.21,-.11,0,.11,.21,.32]){
      const c=Math.cos(phi),s=Math.sin(phi);
      for(let j=-1;j<=1;j++)for(let i=-1;i<=1;i++){
        const u=tx+i*.65,v=ty+j*.65,d=score(u,v,c,s);
        if(d<best){best=d;dx=u;dy=v;angle=phi;}
      }
    }
    const theta=angle;
    for(const phi of [theta-.045,theta,theta+.045])for(const k of [.92,.96,1,1.04,1.08]){
      const d=score(dx,dy,Math.cos(phi)*k,Math.sin(phi)*k);
      if(d<best){best=d;scale=k;angle=phi;}
    }
    if(best>12 || best>baseline*.82)return null;
    return [dx,dy,Math.cos(angle)*scale,Math.sin(angle)*scale,best];
  }
  function track(face,a,b,age) {
    if (!face.bounds || !face.eyes || !face.jaw || !face.contour || face.contour.length<12) return null;
    const w=a.w,h=a.h,c=face.bounds.center,size=face.bounds.size;
    const x=c[0]*w,y=c[1]*h,fw=size[0]*w,fh=size[1]*h;
    if(fw<6 || fh<6 || w!==b.w || h!==b.h || !Number.isFinite(x+y+fw+fh)) return null;
    let tx=0,ty=0,cos=1,sin=0,error=0,eyesAgree=false,adjusted=false;
    if(a!==b){
      const radius=Math.min(26,Math.max(17,Math.round(fw*1.19)));
      const shift=motion(a,b,x,y,Math.min(11,Math.round(fw*.36)),Math.min(12,Math.round(fh*.34)),radius,2);
      [tx,ty,error]=shift;
      if(error>8 && error<42) {
        const fit=refit(a,b,x,y,fw,fh,tx,ty);
        if(fit){[tx,ty,cos,sin,error]=fit;adjusted=true;eyesAgree=error<10;}
      }
      if(error>=28 || (error>15 && Math.hypot(tx,ty)>fw*.55)) return null;
      const left=face.eyes.left.center, right=face.eyes.right.center;
      const dx=(right[0]-left[0])*w,dy=(right[1]-left[1])*h,dist=dx*dx+dy*dy;
      if(!adjusted && dist>55 && error>2) {
        const r=Math.min(5,Math.max(2,Math.round(fw*.13)));
        const l=motion(a,b,left[0]*w,left[1]*h,r,r,3,1,tx,ty);
        const q=motion(a,b,right[0]*w,right[1]*h,r,r,3,1,tx,ty);
        const ex=q[0]-l[0],ey=q[1]-l[1];
        if(l[2]<20 && q[2]<20 && Math.hypot(ex,ey)<.16*Math.sqrt(dist) &&
          Math.hypot(l[0]-tx,l[1]-ty)<3 && Math.hypot(q[0]-tx,q[1]-ty)<3){
          eyesAgree=l[2]<13 && q[2]<13 && Math.hypot(l[0]-tx,l[1]-ty)<1.6 && Math.hypot(q[0]-tx,q[1]-ty)<1.6;
          cos+=.65*(dx*ex+dy*ey)/dist;
          sin=.65*(dx*ey-dy*ex)/dist;
          tx=tx*.5+(l[0]+q[0])*.25;ty=ty*.5+(l[1]+q[1])*.25;
        }
      }
    }
    const point=p=>[(x+tx+cos*(p[0]*w-x)-sin*(p[1]*h-y))/w,
      (y+ty+sin*(p[0]*w-x)+cos*(p[1]*h-y))/h];
    const eye=e=>({...e,center:point(e.center)});
    // A good translation of a textured patch can bridge a slow detection.
    // Require current eye agreement for moving faces and fade geometry first.
    const travel=Math.hypot(tx,ty)/fw;
    const steady=error<6 && travel<.09;
    const aligned=steady || (error<10 && eyesAgree && travel<1.1);
    const expiry=aligned ? maxAge : 140;
    if(age>=expiry)return null;
    const reliability=Math.min(1,(expiry-age)/40,Math.max(0,(28-error)/15));
    const fresh=steady && error<2 ? 1 : Math.max(0,Math.min(1,(140-age)/55));
    return {...face,confidence:reliability,warpConfidence:adjusted?0:reliability*fresh*Math.max(0,1-travel*3),
      bounds:{center:point(c),size:[size[0]*Math.hypot(cos,sin),size[1]*Math.hypot(cos,sin)]},
      contour:face.contour.map(point),protect:(face.protect||[]).map(poly=>poly.map(point)),
      eyes:{left:eye(face.eyes.left),right:eye(face.eyes.right)},
      jaw:{left:point(face.jaw.left),right:point(face.jaw.right),chin:point(face.jaw.chin)}};
  }
  function publish(faces,error='') {
    state={detected:faces.length>0,faces,lastSeen:faces.length?Date.now():0,error};
    if(callback) callback(state);
  }
  async function detect(token) {
    if(!running || paused || token!==generation) return;
    let delay=4;
    try {
      const video=document.getElementById('preview--video');
      if(!video || !video.videoWidth || video.readyState<2){delay=55;return;}
      const time=mediaTime(video);
      if(requestTime===time && lastVideo===video){delay=6;return;}
      requestTime=time;
      const captured=now();
      const scale=Math.min(1,336/Math.max(video.videoWidth,video.videoHeight));
      const w=Math.round(video.videoWidth*scale),h=Math.round(video.videoHeight*scale);
      if(sample.width!==w||sample.height!==h){sample.width=w;sample.height=h;}
      sampleCtx.drawImage(video,0,0,w,h);
      const ref=luma(video,sample);
      const ac=controller=new AbortController();
      const timeout=setTimeout(()=>ac.abort(),900);
      let reply;
      try {
        stats.requests++;
        const api=(window.environment?.publicFolders?.api || 'api').replace(/\/$/,'');
        const r=await fetch(api+'/alignCheck.php',{method:'POST',signal:ac.signal,headers:{'Content-Type':'application/json'},
          body:JSON.stringify({image:sample.toDataURL('image/jpeg',.79)}),cache:'no-store'});
        if(!r.ok) throw Error('align');
        reply=await r.json();
      } finally {clearTimeout(timeout);}
      if(token!==generation) return;
      stats.latency=now()-captured;
      const faces=(reply.faces||[]).filter(f=>f.bounds?.size).sort((l,r)=>r.bounds.size[0]-l.bounds.size[0]).slice(0,2);
      if(!faces.length || stats.latency>maxAge){
        anchor=null;publish([],reply.reason||'');delay=reply.reason==='service_unreachable'?350:12;
      }else{
        stats.detections++;
        anchor={ref,faces,captured};
        publish(faces);
        delay=Math.max(0,14-stats.latency);
      }
    }catch(e){if(token===generation){anchor=null;publish([],'service_unavailable');delay=180;}}
    finally {if(token===generation && running && !paused)timer=setTimeout(()=>detect(token),delay);}
  }
  function clear() {
    generation++;clearTimeout(timer);controller?.abort();controller=null;
    requestTime=-1;anchor=null;lastSample=null;lastVideo=null;state=empty();
  }
  function renderFaces(video, frame){
    if(!anchor || paused || !running || !video?.videoWidth || video.readyState<2) return [];
    const age=stats.age=now()-anchor.captured;
    if(age>=maxAge) return [];
    const sample=luma(video,frame);
    if(anchor.sample===sample) return anchor.output;
    stats.motionFrames++;
    const faces=anchor.faces.map(f=>track(f,anchor.ref,sample,age)).filter(Boolean);
    stats.rejected+=anchor.faces.length-faces.length;
    anchor.sample=sample;anchor.output=faces;
    return faces;
  }
  window.faceBeautyTracker={
    start(cb){clear();callback=cb;running=true;paused=false;detect(generation);},
    pause(){paused=true;clear();},resume(){if(running&&paused){paused=false;detect(generation);}},
    stop(){running=false;paused=false;clear();callback=null;},
    getRenderFace:v=>renderFaces(v)[0]||null,getRenderFaces:renderFaces,
    getState:()=>state,revision:()=>anchor && now()-anchor.captured<maxAge?1:0,stats
  };
})();
