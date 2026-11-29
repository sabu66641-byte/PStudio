const clamp01 = v => Math.max(0, Math.min(1, v));
const toLinear = v => { const c=clamp01(v/255); return c<=0.04045?c/12.92:Math.pow((c+0.055)/1.055,2.4); };
const toSrgb = v => { const c=clamp01(v), e=c<=0.0031308?c*12.92:1.055*Math.pow(c,1/2.4)-0.055; return Math.round(clamp01(e)*255); };
const byte = v => Math.round(Math.max(0,Math.min(255,v)));
function weights(sourceSize,targetSize,targetIndex) {
  const start=targetIndex*sourceSize/targetSize,end=(targetIndex+1)*sourceSize/targetSize,out=[];
  for(let i=Math.floor(start);i<Math.ceil(end);i++){const w=Math.max(0,Math.min(end,i+1)-Math.max(start,i));if(w>0)out.push([Math.min(sourceSize-1,i),w]);}
  return out;
}
function downsample(src,w,h,nw,nh,semantic) {
  const out=new Uint8Array(nw*nh*4),srgb=semantic==="color-srgb",normal=semantic==="normal";
  const xw=Array.from({length:nw},(_,x)=>weights(w,nw,x)),yw=Array.from({length:nh},(_,y)=>weights(h,nh,y));
  for(let y=0;y<nh;y++)for(let x=0;x<nw;x++){
    let total=0,alphaSum=0,r=0,g=0,b=0;
    for(const [sy,wy] of yw[y])for(const [sx,wx] of xw[x]){
      const wt=wx*wy,at=(sy*w+sx)*4,a=src[at+3]/255;total+=wt;alphaSum+=a*wt;
      if(normal){r+=(src[at]/127.5-1)*wt;g+=(src[at+1]/127.5-1)*wt;b+=(src[at+2]/127.5-1)*wt;}
      else if(srgb){r+=toLinear(src[at])*a*wt;g+=toLinear(src[at+1])*a*wt;b+=toLinear(src[at+2])*a*wt;}
      else{r+=src[at]*wt;g+=src[at+1]*wt;b+=src[at+2]*wt;}
    }
    const at=(y*nw+x)*4,a=total?alphaSum/total:0;
    if(normal){const len=Math.hypot(r,g,b),nx=len>1e-8?r/len:0,ny=len>1e-8?g/len:0,nz=len>1e-8?b/len:1;out[at]=byte((nx*.5+.5)*255);out[at+1]=byte((ny*.5+.5)*255);out[at+2]=byte((nz*.5+.5)*255);}
    else if(srgb){const d=alphaSum>1e-8?alphaSum:Math.max(total,1e-8);out[at]=toSrgb(r/d);out[at+1]=toSrgb(g/d);out[at+2]=toSrgb(b/d);}
    else{const d=Math.max(total,1e-8);out[at]=byte(r/d);out[at+1]=byte(g/d);out[at+2]=byte(b/d);}
    out[at+3]=byte(a*255);
  }
  return out;
}
export function buildPStudioRgba8MipChain(input={}) {
  const width=Number(input.width),height=Number(input.height),data=input.data;
  if(!Number.isSafeInteger(width)||width<1||!Number.isSafeInteger(height)||height<1)throw new RangeError("PStudio mip dimensions must be positive integers.");
  if(!(data instanceof Uint8Array)||data.length!==width*height*4)throw new TypeError("PStudio mip input must be tightly packed RGBA8 bytes.");
  const semantic=String(input.semantic||(input.format==="rgba8unorm-srgb"?"color-srgb":"data"));
  if(!["color-srgb","normal","data"].includes(semantic))throw new TypeError("Unsupported PStudio mip semantic.");
  const limit=Math.max(4,Math.min(1024*1024*1024,Number(input.maxMipBytes)||512*1024*1024));
  let w=width,h=height,bytes=w*h*4;
  if(!Number.isSafeInteger(bytes)||bytes>limit)throw new RangeError("PStudio texture exceeds the mip memory budget.");
  const levels=[{width:w,height:h,data:input.copyBaseLevel===false?data:new Uint8Array(data)}];
  while(input.generateMipmaps!==false&&(w>1||h>1)){
    const nw=Math.max(1,Math.floor(w/2)),nh=Math.max(1,Math.floor(h/2)),nb=nw*nh*4;
    if(bytes+nb>limit)throw new RangeError("PStudio mip chain exceeds the memory budget.");
    levels.push({width:nw,height:nh,data:downsample(levels[levels.length-1].data,w,h,nw,nh,semantic)});
    bytes+=nb;w=nw;h=nh;
  }
  return Object.freeze(levels.map(level=>Object.freeze(level)));
}
export function getPStudioRgba8MipLevelCount(width,height) {
  const w=Number(width),h=Number(height);
  if(!Number.isSafeInteger(w)||w<1||!Number.isSafeInteger(h)||h<1)throw new RangeError("PStudio mip dimensions must be positive integers.");
  return 1+Math.floor(Math.log2(Math.max(w,h)));
}
