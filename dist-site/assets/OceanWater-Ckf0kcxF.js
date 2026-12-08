import{i as e,n as t,s as n}from"./index-BpHgWt1M.js";import{B as r,G as i,Hr as a,K as o,Kn as s,U as c,W as l,Xr as u,Yr as d,Zr as f,cr as p,ir as m,rr as h}from"./Game-Cu2rWCiB.js";var g=n(e(),1),_=t(),v=Object.freeze({deep:`#062f4d`,shallow:`#1597a6`,horizon:`#b9dbea`,zenith:`#4f93c9`,foam:`#f2f8fb`}),y=new u(40,60,24).normalize(),b=`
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
`;function S(e,t,n,r){let i=Math.max(1,Math.trunc(n)),a=Math.max(1,Math.trunc(r)),o=i+1,s=a+1,c=new Float32Array(o*s*3),l=new Float32Array(o*s*3),u=new Float32Array(o*s*2),d=0;for(let n=0;n<=a;n++){let r=n/a,o=(r-.5)*t;for(let t=0;t<=i;t++){let n=t/i,a=(n-.5)*e;c[d*3]=a,c[d*3+1]=0,c[d*3+2]=o,l[d*3+1]=1,u[d*2]=n,u[d*2+1]=r,d+=1}}let f=new Uint32Array(i*a*6),p=0;for(let e=0;e<a;e++)for(let t=0;t<i;t++){let n=e*o+t,r=n+o,i=r+1,a=n+1;f[p++]=n,f[p++]=r,f[p++]=a,f[p++]=r,f[p++]=i,f[p++]=a}let g=new m;return g.setAttribute(`position`,new h(c,3)),g.setAttribute(`normal`,new h(l,3)),g.setAttribute(`uv`,new h(u,2)),g.setIndex(new h(f,1)),g.computeBoundingSphere(),g}function C(e,t=1,n=y){let r=Array.from({length:16},()=>new f),i=Array.from({length:16},()=>new f),o=new Float32Array(64),s=new Float32Array(64);e.writeUniformBuffers(o,s);for(let t=0;t<e.count;t++){let e=t*4;r[t].set(o[e],o[e+1],o[e+2],o[e+3]),i[t].set(s[e],s[e+1],s[e+2],s[e+3])}return new a({vertexShader:b,fragmentShader:x,uniforms:{uTime:{value:0},uOrigin:{value:new d(0,0)},uLevel:{value:e.level},uDirKW:{value:r},uAmp:{value:i},uWaveCount:{value:e.count},uCrest:{value:e.maxCrest},uFoamAmount:{value:t},uDeep:{value:new p(v.deep)},uShallow:{value:new p(v.shallow)},uFoam:{value:new p(v.foam)},uSun:{value:n}}})}function w({level:e=0,size:t=[576,576],segments:n=96,seed:a=1,waveCount:u=6,wavelength:d=24,amplitude:f=.42,steepness:p=.75,foam:m=1,field:h,surface:v,clock:y,followPosition:b}){let x=r(),w=c(),T=y??w,E=Math.max(1,Math.min(16,Math.trunc(u))),D=typeof n==`number`?n:n[0],O=typeof n==`number`?n:n[1],{field:k,surface:A}=(0,g.useMemo)(()=>{if(h)return{field:h,surface:v??l(h)};let t=o({seed:a,count:E,wavelength:d,amplitude:f,steepness:p}),n=new i({waves:t,level:e});return{field:n,surface:v??l(n)}},[h,v,e,a,E,d,f,p]);(0,g.useLayoutEffect)(()=>{let e={surface:A,clock:T};return x.waterRef.current=e,()=>{x.waterRef.current===e&&(x.waterRef.current=null)}},[x,A,T]);let j=(0,g.useMemo)(()=>S(t[0],t[1],D,O),[t[0],t[1],D,O]),M=(0,g.useMemo)(()=>C(k,m),[k,m]),N=(0,g.useRef)(0);return(0,g.useEffect)(()=>(N.current+=1,()=>{--N.current,queueMicrotask(()=>{N.current===0&&(j.dispose(),M.dispose())})}),[j,M]),s(e=>{let n=t[0]/D,r=t[1]/O,i=b?.(),a=i?i.x:e.camera.position.x,o=i?i.z:e.camera.position.z;M.uniforms.uOrigin.value.set(Math.round(a/n)*n,Math.round(o/r)*r),M.uniforms.uTime.value=T.time}),(0,_.jsx)(`mesh`,{geometry:j,material:M,frustumCulled:!1})}export{y as n,w as r,v as t};