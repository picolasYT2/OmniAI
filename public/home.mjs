const hero = document.querySelector('.hero');
const stage = document.querySelector('.hero-stage');
const space = document.querySelector('.space');
const canvas = document.querySelector('#orbit');
const eclipse = document.querySelector('.eclipse');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = value => Math.min(1, Math.max(0, value));

const vertex = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0, 1);
}`;
const fragment = `#version 300 es
precision highp float;
out vec4 color;
uniform vec2 resolution, cursor;
uniform float time, dive, intro;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 453.22));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x),
    mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y);
}
float textureGas(float r, float angle) {
  vec2 q = vec2(r * 17.0, angle * 2.0 + time * .4);
  float f = noise(q) * .58 + noise(q * 2.8) * .27 + noise(q * 7.0) * .15;
  return .3 + .7 * smoothstep(.15,.87,f)
    + .27*sin(r*120.0 + noise(q*.65)*15.0);
}
vec3 disk(float r, float angle, float strength) {
  float inner = smoothstep(.68,.82,r);
  float outer = 1.0-smoothstep(1.52,2.48,r);
  float flow = textureGas(r,angle + r*1.25);
  float heat = (.72+.62*cos(angle-.54)) * (1.0-smoothstep(.74,2.35,r));
  float sparks = pow(max(0.0,noise(vec2(r*70.0,angle*26.0-time*2.0))),15.0);
  vec3 ember = vec3(.94,.115,.028);
  vec3 whiteHot = vec3(1.0,.76,.52);
  return mix(ember,whiteHot,smoothstep(.42,1.05,heat))
    * (flow*heat*1.7 + sparks*.75) * inner*outer*strength;
}
void main() {
  float aspect = resolution.x / resolution.y;
  float mobile = 1.0 - smoothstep(.78,1.36,aspect);
  vec2 center = vec2(mix(.68,.50,mobile), mix(.54,.62,mobile));
  vec2 uv = (gl_FragCoord.xy / resolution - center) * vec2(aspect,1.0);
  vec2 lens = (cursor - center) * vec2(aspect,1.0);
  float hover = exp(-dot(uv-lens,uv-lens)*55.0);
  uv -= (uv-lens)*hover*.095;
  float reveal = mix(.79,1.0,intro);
  vec2 point = uv * 5.3 / (reveal * (1.0+dive*2.3)) + vec2(dive*.62,0.0);
  float tilt = .16;
  vec2 p = mat2(cos(tilt),sin(tilt),-sin(tilt),cos(tilt))*point;
  float radius = length(p);
  float theta = atan(p.y,p.x);
  float distortion = .86 + .36 / max(radius,.46);
  vec2 starUV = (p*distortion) * 59.0;
  vec2 tile = floor(starUV);
  vec2 offset = vec2(hash(tile+21.2),hash(tile+11.1))-.5;
  float star = exp(-dot(fract(starUV)-.5-offset,fract(starUV)-.5-offset)*76.0);
  star *= smoothstep(.965, 1.0, hash(tile)) * (.7 + .3*sin(time*.6 + hash(tile)*100.0));
  float occlusion = smoothstep(.64,.69,radius);
  vec3 col = (vec3(.034,.009,.007) + vec3(.072,.019,.013)*noise(p*1.9+6.0)
    + star*vec3(.82,.52,.37)) * occlusion;
  float glow = exp(-abs(radius-.705)*6.5) * (.52+.35*cos(theta-1.7));
  col += vec3(.65,.12,.033)*glow*.28*occlusion;
  float bend = .17 / max(.34, radius*radius);
  float radial = length(vec2(p.x,p.y * 5.2));
  float diskAngle = atan(p.y*5.2,p.x);
  vec3 near = disk(radial,diskAngle,1.0 + hover*.38);
  float farRad = length(vec2(p.x,(p.y - bend)*2.05));
  vec3 far = disk(farRad,atan((p.y-bend)*2.05,p.x),.85);
  float arc = exp(-pow((radius-.821)*8.0,2.0))*(.55+.45*sin(theta));
  far += vec3(.76,.14,.033)*arc*.35;
  col += far * occlusion * smoothstep(-.11,.45,p.y);
  col += near * max(occlusion,1.0-smoothstep(-.25,-.015,p.y));
  float rim = exp(-pow((radius-.675)*134.0,2.0));
  float rimBroad = exp(-pow((radius-.696)*40.0,2.0));
  col += (rim*vec3(.83,.25,.095)+rimBroad*vec3(.28,.061,.024))*(.5+.5*sin(theta+.8));
  col += vec3(.61,.095,.018)*exp(-abs(p.y)*8.0)*exp(-radius*.9)*occlusion*.33;
  col += vec3(.2,.036,.01)*dive*exp(-radius*.68);
  col = 1.0 - exp(-col * (1.4+dive*.72));
  col *= clamp(1.1 - dot(uv,uv)*.25,.66,1.0);
  col += (hash(gl_FragCoord.xy)-.5)*.02;
  color = vec4(max(vec3(.009,.003,.003),col),1.0);
}`;

function setupOrbit() {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'low-power' });
  if (!gl) return null;
  function compile(type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    gl.deleteShader(shader);
    return null;
  }
  const vs = compile(gl.VERTEX_SHADER, vertex);
  const fs = compile(gl.FRAGMENT_SHADER, fragment);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindVertexArray(gl.createVertexArray());
  const uniform = Object.fromEntries(['resolution','cursor','time','dive','intro']
    .map(name => [name, gl.getUniformLocation(program, name)]));

  let pixelBudget = 480_000;
  function resize() {
    const { clientWidth: w, clientHeight: h } = stage;
    const scale = Math.min(devicePixelRatio, 1.2, Math.sqrt(pixelBudget / Math.max(1, w * h)));
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(uniform.resolution, canvas.width, canvas.height);
  }
  new ResizeObserver(resize).observe(stage);
  resize();
  function draw(now, progress, point, entrance) {
    if (gl.isContextLost()) return;
    gl.uniform2f(uniform.cursor, point.x, point.y);
    gl.uniform1f(uniform.time, now / 1000);
    gl.uniform1f(uniform.dive, progress);
    gl.uniform1f(uniform.intro, entrance);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  return { draw, lowerResolution() { pixelBudget = 240_000; resize(); } };
}

let orbit = null;
try { orbit = setupOrbit(); } catch { /* CSS covers unavailable graphics. */ }
if (orbit) space.classList.add('has-gl');
const pointer = { x: -1, y: -1 };
stage.addEventListener('pointermove', event => {
  const rect = stage.getBoundingClientRect();
  pointer.x = (event.clientX - rect.left) / rect.width;
  pointer.y = 1 - (event.clientY - rect.top) / rect.height;
}, { passive: true });
stage.addEventListener('pointerleave', () => { pointer.x = -1; pointer.y = -1; });
canvas.addEventListener('webglcontextlost', () => { space.classList.remove('has-gl'); orbit = null; });

let pendingFrame = 0;
let lastFrame = 0;
let slowFrames = 0;
let resized = false;
let topVisible = true;
let closingVisible = false;
const start = performance.now();

function schedule() {
  if (!pendingFrame && !document.hidden) pendingFrame = requestAnimationFrame(update);
}

function update(now) {
  pendingFrame = 0;
  const still = reduced.matches;
  if (topVisible) {
    const rect = hero.getBoundingClientRect();
    const travel = Math.max(1, rect.height - stage.clientHeight);
    const progress = still ? 0 : clamp(-rect.top / travel);
    stage.style.setProperty('--dive', progress);
    stage.style.setProperty('--flood', clamp((progress - .78) / .22));
    const timeSinceFrame = now - lastFrame;
    if (orbit && (timeSinceFrame >= 30 || still)) {
      if (!still && !resized && lastFrame && timeSinceFrame > 62 && timeSinceFrame < 350 && ++slowFrames >= 12) {
        resized = true;
        orbit.lowerResolution();
      }
      orbit.draw(still ? 0 : now, progress, still ? { x: -1, y: -1 } : pointer,
        still ? 1 : clamp((now - start) / 900));
      lastFrame = now;
    }
  }
  if (closingVisible) {
    const rect = eclipse.parentElement.getBoundingClientRect();
    eclipse.style.setProperty('--eclipse', still ? 1 : clamp(1 - Math.abs(rect.top + rect.height / 2 - innerHeight / 2) / innerHeight));
  }
  if (topVisible && orbit && !still) schedule();
}

const visibility = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.target === hero) topVisible = entry.isIntersecting;
    else closingVisible = entry.isIntersecting;
  }
  lastFrame = 0;
  schedule();
});
visibility.observe(hero);
visibility.observe(eclipse.parentElement);
window.addEventListener('scroll', schedule, { passive: true });
window.addEventListener('resize', schedule);
document.addEventListener('visibilitychange', schedule);
reduced.addEventListener('change', schedule);
document.body.classList.add('intro');
schedule();

if (!reduced.matches) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('visible');
      observer.unobserve(entry.target);
    }
  }, { threshold: .14 });
  for (const node of document.querySelectorAll('.statement-inner, .model-card, .api-grid')) {
    node.classList.add('reveal');
    observer.observe(node);
  }
  document.body.classList.add('reveal-enabled');
}

for (const copy of document.querySelectorAll('[data-copy]')) {
  const status = document.getElementById(copy.dataset.status);
  const example = document.getElementById(copy.dataset.copy);
  if (!navigator.clipboard) continue;
  copy.hidden = false;
  let reset;
  copy.addEventListener('click', async () => {
    clearTimeout(reset);
    try {
      await navigator.clipboard.writeText(example.textContent.trim());
      status.textContent = 'Copiado al portapapeles.';
      copy.textContent = 'Copiado';
    } catch {
      status.textContent = 'No se pudo copiar al portapapeles.';
      copy.textContent = 'No se pudo copiar';
    }
    reset = setTimeout(() => { copy.textContent = 'Copiar'; }, 1800);
  });
}
