"use strict";
// Public name retained for the studio and workshop. All processing stays
// inside the camera canvas, including on kiosks without a WebGL driver.
(function () {
  let canvas,ctx,lastVideo,lastParams,lastRevision,liveParams,warpCopy=new Uint8ClampedArray(0);
  const shape=document.createElement('canvas'), matte=document.createElement('canvas');
  const path=shape.getContext('2d',{willReadFrequently:true});
  const blur=matte.getContext('2d',{willReadFrequently:true});
  const stats={drawn:0,unique:0,faces:0,ms:0,meanMs:0,lastFrame:null};
  const clamp=x=>Math.max(0,Math.min(1,x));
  const s=(a,b,x)=>{const t=clamp((x-a)/(b-a));return t*t*(3-2*t);};
  // A small sensor-aligned mask keeps the work independent of capture resolution.
  // Use separate falloffs for the hairline/jaw and the much smaller facial features.
  const mw=96,mh=112;
  shape.width=matte.width=mw;
  shape.height=matte.height=mh;
  const weights=new Float32Array(mw*mh*2), scan=new Float32Array(mw*2);

  function feather(radius) {
    blur.clearRect(0,0,mw,mh);
    blur.filter='blur('+radius+'px)';
    blur.drawImage(shape,0,0);
    return blur.getImageData(0,0,mw,mh).data;
  }

  function mask(face,x,y,w,h,W,H,fw,fh,rosy) {
    const features=face.protect||[];
    // Eye corners stay fixed when the gaze changes. Rotate the blush with the face.
    function anchor(i,eye){
      const corners=features[i];
      if(!corners?.[8])return [eye.center[0]*W,eye.center[1]*H];
      return [(corners[0][0]+corners[8][0])*.5*W,(corners[0][1]+corners[8][1])*.5*H];
    }
    const [lx,ly]=anchor(0,face.eyes.left),[rx,ry]=anchor(1,face.eyes.right);
    const span=Math.max(1,Math.hypot(rx-lx,ry-ly)),cos=(rx-lx)/span,sin=(ry-ly)/span;
    const mx=(lx+rx)*.5,my=(ly+ry)*.5;
    function polygon(points,forehead){
      if(!points?.length)return;
      path.beginPath();
      for(const point of points){
        let u=point[0]*W,v=point[1]*H;
        if(forehead){
          // The top landmark is on the forehead, below the hairline.
          const above=((u-mx)*sin-(v-my)*cos)/fh;
          const extend=.085*fh*s(.09,.34,above);
          u+=sin*extend;v-=cos*extend;
        }
        path.lineTo((u-x)*mw/w,(v-y)*mh/h);
      }
      path.closePath();path.fill();
      if(!forehead)path.stroke();
    }
    path.clearRect(0,0,mw,mh);
    polygon(face.contour,true);
    const outline=feather(4.4);
    path.clearRect(0,0,mw,mh);
    path.lineJoin='round';path.lineWidth=1.2;
    for(const feature of features)polygon(feature,false);
    const protectedArea=feather(1.65);

    for(let j=0,k=0;j<mh;j++){
      const dy=y+(j+.5)*h/mh-my;
      for(let i=0;i<mw;i++,k++){
        const alpha=outline[k*4+3];
        const idx=k*2;
        weights[idx]=weights[idx+1]=0;
        if(alpha<109)continue;
        const dx=x+(i+.5)*w/mw-mx;
        const down=(dy*cos-dx*sin)/fh;
        // Let both sides of each transition run to zero slope. Clipping a
        // blurred mask to the original polygon reintroduces a hard step.
        const skin=s(108,253,alpha)*(1-s(3,126,protectedArea[k*4+3]))*s(-.49,-.20,down);
        weights[idx]=skin;
        if(rosy && skin && down>0){
          const across=Math.abs(dx*cos+dy*sin);
          const u=(across-span*.5-.052*fw)/(.315*fw);
          const v=(down-.174)/.235;
          const cheek=Math.max(0,1-u*u-v*v);
          weights[idx+1]=skin*cheek*cheek*s(.01,.118,down);
        }
      }
    }
  }
  let working=new Uint8ClampedArray(0);
  function retouch(f,p,W,H) {
    const [cx,cy]=f.bounds.center,fw=f.bounds.size[0]*W,fh=f.bounds.size[1]*H;
    if(fw<28 || fh<28 || !f.confidence || !f.contour?.length) return;
    const x=Math.max(0,Math.floor(cx*W-fw*.69)),y=Math.max(0,Math.floor(cy*H-fh*.63));
    const w=Math.min(W-x,Math.ceil(fw*1.38)),h=Math.min(H-y,Math.ceil(fh*1.26));
    if(w<6||h<6)return;
    const a=ctx.getImageData(x,y,w,h),src=a.data;
    const norm=key=>clamp((Number(p[key])||0)/100);
    const smooth=norm('smooth'),white=norm('white'),rosy=norm('rosy'),clarity=norm('clarity');
    if(smooth||clarity||white||rosy)mask(f,x,y,w,h,W,H,fw,fh,rosy);
    const eyes=[f.eyes.left,f.eyes.right];
    const eyeDist=Math.hypot((eyes[0].center[0]-eyes[1].center[0])*W,(eyes[0].center[1]-eyes[1].center[1])*H);
    const roll=Math.abs(eyes[0].center[1]-eyes[1].center[1])*H/Math.max(eyeDist,1);
    const turn=Math.min(eyes[0].width,eyes[1].width)/Math.max(eyes[0].width,eyes[1].width,.001);
    const safe=f.warpConfidence*s(.5,.85,turn)*s(.6,.28,roll)*s(.21,.33,eyeDist/fw);
    // Work in sensor pixels, not stretched screen coordinates. Even at 100%
    // eyelids move only a fraction of an eye width and cheeks by < 2.6% of face width.
    // The two eye and two cheek regions use the same unmodified pixels.
    if (warpCopy.length<src.length) warpCopy=new Uint8ClampedArray(src.length);
    let saved=false;
    function warp(point,r,amount,radial) {
      if(Math.abs(amount)<.001||r<3)return;
      const ax=point[0]*W-x,ay=point[1]*H-y;
      const x0=Math.max(1,Math.floor(ax-r)),x1=Math.min(w-2,Math.ceil(ax+r));
      const y0=Math.max(1,Math.floor(ay-r)),y1=Math.min(h-2,Math.ceil(ay+r));
      if(!saved){warpCopy.set(src);saved=true;}
      const copy=warpCopy;
      for(let j=y0;j<=y1;j++)for(let i=x0;i<=x1;i++){
        const u=i-ax,v=j-ay,t=1-(u*u+v*v)/(r*r);
        if(t<=0)continue;
        const d=amount*t*t;
        const px=Math.max(0,Math.min(w-1.001,i+(radial?-u*d:d)));
        const py=Math.max(0,Math.min(h-1.001,j-(radial?v*d:0)));
        const left=px|0,top=py|0,dx=px-left,dy=py-top,at=4*(top*w+left),row=w*4;
        const out=4*(j*w+i);
        for(let c=0;c<3;c++){
          const t0=at+c;
          src[out+c]=(1-dy)*((1-dx)*copy[t0]+dx*copy[t0+4])+dy*((1-dx)*copy[t0+row]+dx*copy[t0+row+4]);
        }
      }
    }
    for (const eye of eyes) {
      const open=s(.09,.25,eye.height*H/Math.max(1,eye.width*W));
      warp(eye.center,Math.min(eye.width*W*1.01,eyeDist*.43),norm('eye')*.165*safe*open,true);
    }
    const shrink=norm('slim')*fw*.025*safe;
    warp(f.jaw.left,fw*.235,-shrink,false);
    warp(f.jaw.right,fw*.235,shrink,false);
    if(!smooth&&!clarity&&!white&&!rosy){ctx.putImageData(a,x,y);return;}
    const blend=smooth*.76-clarity*.19;
    const stride=4*w,step=blend?Math.max(1,Math.min(6,Math.round(fw*.009))):0;
    const sx=step*4,sy=step*stride;
    // Only texture operations need an immutable neighborhood.
    if(blend){
      if(working.length<src.length)working=new Uint8ClampedArray(src.length);
      working.set(src);
    }
    const input=blend?working:src;
    for(let j=step;j<h-step;j++){
      // Sample at pixel centres. Interpolate vertically once per scanline,
      // then horizontally so even a close-up has no grid-sized colour steps.
      const v=Math.max(0,Math.min(mh-1.001,(j+.5)*mh/h-.5));
      const row=(v|0)*mw*2,ty=v-(v|0);
      for(let q=0;q<scan.length;q++){
        const top=weights[row+q];
        scan[q]=top+ty*(weights[row+scan.length+q]-top);
      }
      for(let i=step;i<w-step;i++){
        const u=Math.max(0,Math.min(mw-1.001,(i+.5)*mw/w-.5));
        const m=(u|0)*2,tx=u-(u|0);
        const coverage=scan[m]+tx*(scan[m+2]-scan[m]);
        if(coverage<.002)continue;
        const k=j*stride+i*4,r=input[k],g=input[k+1],b=input[k+2];
        const lum=.299*r+.587*g+.114*b,red=(r-lum)*.713,blue=(b-lum)*.564;
        const skin=f.confidence*s(0,10,red)*s(62,38,red)*s(8,-5,blue)*s(-68,-45,blue)
          *s(17,52,lum)*s(253,226,lum);
        if(skin<.006)continue;
        if(blend){
          const d1=k-sx,d2=k+sx,d3=k-sy,d4=k+sy;
          const g1=g-input[d1+1],g2=g-input[d2+1],g3=g-input[d3+1],g4=g-input[d4+1];
          const a1=1/(1+g1*g1*.004),a2=1/(1+g2*g2*.004),a3=1/(1+g3*g3*.004),a4=1/(1+g4*g4*.004);
          const gain=blend*skin*coverage/(a1+a2+a3+a4+1);
          for(let ch=0;ch<3;ch++){
            const old=input[k+ch];
            const delta=(input[d1+ch]-old)*a1+(input[d2+ch]-old)*a2
              +(input[d3+ch]-old)*a3+(input[d4+ch]-old)*a4;
            src[k+ch]=old+delta*gain;
          }
        }
        if(!white&&!rosy)continue;
        const mid=skin*4*(lum/255)*(1-lum/255)*s(251,206,Math.max(r,g,b));
        const light=white*mid*coverage;
        const yellow=clamp((g-b)/32);
        // Reduce excess yellow without bleaching shadows. Limit pink on
        // already flushed skin and keep it off the forehead, nose and chin.
        const pink=rosy*mid*(scan[m+1]+tx*(scan[m+3]-scan[m+1]))*s(48,25,red);
        src[k]+=light*(14+(lum-r)*.06+yellow)+pink*11;
        src[k+1]+=light*(14+(lum-g)*.06-yellow)-pink*2;
        src[k+2]+=light*(14+(lum-b)*.06+yellow*5)+pink;
      }
    }
    ctx.putImageData(a,x,y);
  }
  function render(video,params,faces,shutter=false) {
    if(!ctx||!video.videoWidth||!video.videoHeight||video.readyState<2)return false;
    // Bound live processing only. Sample a new sensor-resolution frame at shutter time.
    const t=performance.now(),k=shutter?1:Math.min(1,768/Math.max(video.videoWidth,video.videoHeight));
    const w=Math.round(video.videoWidth*k),h=Math.round(video.videoHeight*k);
    liveParams=params;
    const tracker=window.faceBeautyTracker;
    const revision=faces===undefined ? tracker?.revision?.() || 0 : null;
    const frame=video.getVideoPlaybackQuality?.().totalVideoFrames || video.currentTime;
    const settings=[params.smooth,params.white,params.rosy,params.clarity,params.eye,params.slim].join('/');
    if(!shutter && frame===stats.lastFrame && video===lastVideo && lastParams===settings &&
      revision!==null && revision===lastRevision && canvas.width===w && canvas.height===h)return true;
    lastVideo=video;lastParams=settings;lastRevision=revision;
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    ctx.drawImage(video,0,0,w,h);
    // Track directly on the exact unmodified bitmap that will be shown.
    // This also avoids decoding the same camera buffer twice for motion.
    if(faces===undefined)faces=tracker?.getRenderFaces(video,canvas)||[];
    const current=Array.isArray(faces)?faces:(faces?[faces]:[]);
    const seen=[];
    for(const f of current){
      if(seen.some(c=>Math.hypot((f.bounds.center[0]-c[0])*w,(f.bounds.center[1]-c[1])*h)<f.bounds.size[0]*w*.52))continue;
      retouch(f,params,w,h);seen.push(f.bounds.center);
    }
    stats.drawn++;stats.faces=seen.length;
    const stamp=frame;
    if(stamp!==stats.lastFrame){stats.lastFrame=stamp;stats.unique++;}
    stats.ms=performance.now()-t;
    stats.meanMs=stats.meanMs*.95+stats.ms*.05;
    return true;
  }
  window.beautyGl={
    init(el){stats.lastFrame=null;canvas=el;ctx=el.getContext('2d',{alpha:false,willReadFrequently:true});return !!ctx;},
    prepareCapture(video) {
      if(!liveParams || lastVideo!==video) return false;
      return render(video,liveParams,undefined,true);
    },
    render,stats,isReady:()=>!!ctx,isSupported:()=>!!document.createElement('canvas').getContext('2d'),
    stop(){liveParams=null;lastVideo=null;if(ctx)ctx.clearRect(0,0,canvas.width,canvas.height);stats.lastFrame=null;}
  };
})();
