import{i as e,n as t,s as n}from"./index-DA8Y78pH.js";import{M as r,Mn as i,Mr as a,N as o,Nr as s,O as c,P as l,Pr as u,Rn as d,Sn as f,j as p,jn as m,wr as h}from"./Game-DNYVE-6R.js";var g=n(e(),1),_=t(),v=Object.freeze({deep:`#062f4d`,shallow:`#1597a6`,horizon:`#b9dbea`,zenith:`#4f93c9`,foam:`#f2f8fb`}),y=new s(40,60,24).normalize(),b=`
uniform float uTime;
uniform vec2 uOrigin;
uniform float uLevel;
uniform vec4 uDirKW[16];
uniform vec4 uAmp[16];
uniform int uWaveCount;
varying vec3 vWorld;

void main() {
    vec2 rest = position.xz + uOrigin;
    vec3 p = vec3(rest.x, uLevel, rest.y);
    for (int i = 0; i < 16; i++) {
        if (i >= uWaveCount) break;
        vec4 d = uDirKW[i];
        vec4 w = uAmp[i];
        float theta = d.z * (d.x * rest.x + d.y * rest.y) - d.w * uTime + w.z;
        p.x += w.w * d.x * cos(theta);
        p.z += w.w * d.y * cos(theta);
        p.y += w.x * sin(theta);
    }
    vWorld = p;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`,x=`
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uFoam;
uniform vec3 uSun;
uniform float uLevel;
uniform float uCrest;
uniform float uFoamAmount;
varying vec3 vWorld;

void main() {
    vec3 n = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
    if (n.y < 0.0) n = -n;
    float lift = clamp((vWorld.y - uLevel) / max(uCrest, 0.05) * 0.5 + 0.5, 0.0, 1.0);
    float diffuse = max(dot(n, uSun), 0.0);
    float heightBand = floor(lift * 5.0) / 4.0;
    float lightBand = floor(diffuse * 4.0) / 3.0;
    vec3 col = mix(uDeep, uShallow, clamp(heightBand * 0.65 + lightBand * 0.25, 0.0, 1.0));
    float foam = step(0.88, lift) * step(0.35, diffuse) * uFoamAmount;
    col = mix(col, uFoam, foam);
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
}
`;function S(e,t,n,r){let a=Math.max(1,Math.trunc(n)),o=Math.max(1,Math.trunc(r)),s=a+1,c=o+1,l=new Float32Array(s*c*3),u=new Float32Array(s*c*3),d=new Float32Array(s*c*2),f=0;for(let n=0;n<=o;n++){let r=n/o,i=(r-.5)*t;for(let t=0;t<=a;t++){let n=t/a,o=(n-.5)*e;l[f*3]=o,l[f*3+1]=0,l[f*3+2]=i,u[f*3+1]=1,d[f*2]=n,d[f*2+1]=r,f+=1}}let p=new Uint32Array(a*o*6),h=0;for(let e=0;e<o;e++)for(let t=0;t<a;t++){let n=e*s+t,r=n+s,i=r+1,a=n+1;p[h++]=n,p[h++]=r,p[h++]=a,p[h++]=r,p[h++]=i,p[h++]=a}let g=new i;return g.setAttribute(`position`,new m(l,3)),g.setAttribute(`normal`,new m(u,3)),g.setAttribute(`uv`,new m(d,2)),g.setIndex(new m(p,1)),g.computeBoundingSphere(),g}function C(e,t=1,n=y){let r=Array.from({length:16},()=>new u),i=Array.from({length:16},()=>new u),o=new Float32Array(64),s=new Float32Array(64);e.writeUniformBuffers(o,s);for(let t=0;t<e.count;t++){let e=t*4;r[t].set(o[e],o[e+1],o[e+2],o[e+3]),i[t].set(s[e],s[e+1],s[e+2],s[e+3])}return new h({vertexShader:b,fragmentShader:x,uniforms:{uTime:{value:0},uOrigin:{value:new a(0,0)},uLevel:{value:e.level},uDirKW:{value:r},uAmp:{value:i},uWaveCount:{value:e.count},uCrest:{value:e.maxCrest},uFoamAmount:{value:t},uDeep:{value:new d(v.deep)},uShallow:{value:new d(v.shallow)},uFoam:{value:new d(v.foam)},uSun:{value:n}}})}function w({level:e=0,size:t=[576,576],segments:n=96,seed:i=1,waveCount:a=6,wavelength:s=24,amplitude:u=.42,steepness:d=.75,foam:m=1,field:h,surface:v,clock:y,followPosition:b}){let x=c(),w=p(),T=y??w,E=Math.max(1,Math.min(16,Math.trunc(a))),D=typeof n==`number`?n:n[0],O=typeof n==`number`?n:n[1],{field:k,surface:A}=(0,g.useMemo)(()=>{if(h)return{field:h,surface:v??r(h)};let t=l({seed:i,count:E,wavelength:s,amplitude:u,steepness:d}),n=new o({waves:t,level:e});return{field:n,surface:v??r(n)}},[h,v,e,i,E,s,u,d]);(0,g.useLayoutEffect)(()=>{let e={surface:A,clock:T};return x.waterRef.current=e,()=>{x.waterRef.current===e&&(x.waterRef.current=null)}},[x,A,T]);let j=(0,g.useMemo)(()=>S(t[0],t[1],D,O),[t[0],t[1],D,O]),M=(0,g.useMemo)(()=>C(k,m),[k,m]),N=(0,g.useRef)(0);return(0,g.useEffect)(()=>(N.current+=1,()=>{--N.current,queueMicrotask(()=>{N.current===0&&(j.dispose(),M.dispose())})}),[j,M]),f(e=>{let n=t[0]/D,r=t[1]/O,i=b?.(),a=i?i.x:e.camera.position.x,o=i?i.z:e.camera.position.z;M.uniforms.uOrigin.value.set(Math.round(a/n)*n,Math.round(o/r)*r),M.uniforms.uTime.value=T.time}),(0,_.jsx)(`mesh`,{geometry:j,material:M,frustumCulled:!1})}export{y as n,w as r,v as t};