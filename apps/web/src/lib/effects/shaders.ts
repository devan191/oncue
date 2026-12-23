export const VERTEX = `#version 300 es
in vec2 at;
out vec2 uv;
void main() { uv = at * 0.5 + 0.5; gl_Position = vec4(at, 0.0, 1.0); }`;

/**
 * The room without the person, at a quarter of the size, in light and not in screen colours: that is how a lens
 * mixes, and why lamps stay bright when they blur. Alpha is how much room a point holds.
 */
export const ROOM = `#version 300 es
precision highp float;
in vec2 uv; out vec4 color;
uniform sampler2D picture, person;
uniform vec2 pixel; uniform vec2 edge; uniform float power;
void main() {
  vec4 sum = vec4(0.0);
  for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) {
    vec2 p = uv + (vec2(x, y) * 2.0 - 1.0) * pixel;
    // A little beyond the outline too, or the colour of hair and sleeves would glow around the person.
    float near = 0.0;
    vec2 s = 1.2 / vec2(textureSize(person, 0));
    for (int i = 0; i < 4; i++) near = max(near, texture(person, p + vec2(i < 2 ? s.x : -s.x, i % 2 == 0 ? s.y : -s.y)).r);
    float room = 1.0 - smoothstep(edge.x, edge.x + 0.35, near);
    vec3 c = pow(texture(picture, p).rgb, vec3(power));
    float w = room + 0.0015;
    sum += vec4(c * w, w);
  }
  color = sum / 4.0;
}`;

/** A round opening, like a lens: every point spreads into an even disc. A soft bell shape looks like fog instead. */
export const LENS = `#version 300 es
precision highp float;
in vec2 uv; out vec4 color;
uniform sampler2D room; uniform vec2 pixel; uniform float radius;
void main() {
  vec4 sum = vec4(0.0);
  const int N = 72;
  // Wide discs read from smaller copies, so no gaps show between the points.
  float lod = max(0.0, log2(radius / 7.0));
  for (int i = 0; i < N; i++) {
    float r = sqrt((float(i) + 0.5) / float(N)) * radius, a = float(i) * 2.399963;
    vec4 c = textureLod(room, uv + vec2(cos(a), sin(a)) * r * pixel, lod);
    // Bright points win a little, which is what makes discs out of lamps.
    float l = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)) / max(c.a, 0.001);
    sum += c * (1.0 + 1.6 * l * l);
  }
  color = sum / float(N);
}`;

/** Takes the last grain out of the disc. */
export const SMOOTH = `#version 300 es
precision highp float;
in vec2 uv; out vec4 color;
uniform sampler2D room; uniform vec2 pixel;
void main() {
  vec4 sum = vec4(0.0);
  for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++) sum += texture(room, uv + (vec2(x, y) * 2.0 - 1.0) * pixel * 0.75);
  color = sum / 4.0;
}`;

export const FINAL = `#version 300 es
precision highp float;
in vec2 uv; out vec4 color;
uniform sampler2D picture, person, room, blurred, backdrop;
uniform vec2 pixel;        // one pixel of the camera picture
uniform vec4 frame;        // the part of the picture to show: x, y, width, height
uniform vec4 fit;          // the same for the backdrop, so it is never stretched
uniform int background;    // 0 as it is, 1 blurred, 2 backdrop
uniform vec2 edge;         // what counts as outside and inside in the outline
uniform float power;       // of the room textures
uniform float blurMix, touchUp, gain, portrait;
uniform vec2 face;         // middle of the person
uniform vec3 tint; uniform float saturation, contrast, lift, vignette;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 colourOf(vec4 r) { return pow(r.rgb / max(r.a, 0.0001), vec3(1.0 / power)); }

// The outline is small. Neighbours of a similar colour count more, so its edge follows the real one.
float personAt(vec2 p, vec3 here) {
  float sum = 0.0, total = 0.0;
  vec2 s = 1.0 / vec2(textureSize(person, 0));
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 q = p + vec2(x, y) * s * 0.9;
    vec3 d = texture(picture, q).rgb - here;
    float w = exp(-dot(d, d) * 26.0) + 0.02;
    sum += texture(person, q).r * w; total += w;
  }
  return smoothstep(edge.x, edge.y, sum / total);
}

float skin(vec3 c) {
  float cb = 0.5 - 0.169 * c.r - 0.331 * c.g + 0.5 * c.b;
  float cr = 0.5 + 0.5 * c.r - 0.419 * c.g - 0.081 * c.b;
  vec2 d = (vec2(cb, cr) - vec2(0.43, 0.585)) / vec2(0.065, 0.06);
  return smoothstep(1.7, 0.7, length(d));
}

// Smooths small differences and leaves big ones: pores go, eyes and the outline stay.
vec3 soften(vec2 p, vec3 here, float amount) {
  vec3 sum = here; float total = 1.0;
  float reach = 1.5 + 5.5 * amount;
  for (int i = 0; i < 20; i++) {
    float a = float(i) * 2.39996, r = sqrt(float(i + 1) / 20.0) * reach;
    vec3 c = texture(picture, p + vec2(cos(a), sin(a)) * r * pixel).rgb;
    float d = luma(c) - luma(here);
    float w = exp(-d * d * 420.0);
    sum += c * w; total += w;
  }
  return mix(here, sum / total, 0.92);
}

vec3 brighten(vec3 c, float by) {
  // A curve, not a multiplication, so windows and foreheads do not burn out.
  vec3 out_ = pow(max(c, 0.0), vec3(1.0 / by));
  float l = luma(out_);
  return mix(vec3(l), out_, 1.0 + 0.12 * (by - 1.0));
}

void main() {
  vec2 p = frame.xy + uv * frame.zw;
  vec3 raw = texture(picture, p).rgb;
  vec3 me = raw;
  bool cut = background > 0 || portrait > 0.0;
  float mine = cut ? personAt(p, raw) : 1.0;

  if (touchUp > 0.0) me = mix(me, soften(p, raw, touchUp), skin(raw) * min(1.0, touchUp * 1.6));
  if (background > 0 && mine > 0.0 && mine < 0.99) {
    // A point at the edge of hair is part hair, part wall. Take the wall out, or it follows into the new room
    // as a pale rim.
    vec3 wall = colourOf(textureLod(room, p, 2.0));
    // The light outline is only a guess at how much is wall, so less is taken out.
    float least = edge.x > 0.2 ? 0.75 : 0.3;
    vec3 pure = clamp(wall + (me - wall) / max(mine, least), 0.0, 1.0);
    me = mix(pure, me, smoothstep(0.75, 0.99, mine));
  }
  me = brighten(me, gain);

  vec3 behind = brighten(raw, gain);
  if (background == 1) behind = mix(behind, brighten(colourOf(texture(blurred, p)), gain), blurMix);
  else if (background == 2) {
    vec2 at = fit.xy + uv * fit.zw;
    behind = texture(backdrop, at).rgb;
    // The new room's light reaches a little way around the person, as a real one's would.
    float rim = smoothstep(0.02, 0.5, textureLod(room, p, 2.0).a) * mine;
    me = 1.0 - (1.0 - me) * (1.0 - textureLod(backdrop, at, 6.0).rgb * rim * 0.16);
  }

  if (portrait > 0.0) {
    float glow = exp(-dot((p - face) * vec2(1.5, 1.1), (p - face) * vec2(1.5, 1.1)) * 5.0);
    me = brighten(me, 1.0 + 0.5 * portrait * glow) * (1.0 + 0.06 * portrait * glow * vec3(1.0, 0.97, 0.9));
    behind *= 1.0 - 0.5 * portrait;
  }
  vec3 c = cut ? mix(behind, me, mine) : me;

  c = (c - 0.5) * contrast + 0.5;
  c = mix(vec3(luma(c)), c, saturation) * tint;
  c = lift + c * (1.0 - lift);
  vec2 v = uv - 0.5;
  c *= 1.0 - vignette * smoothstep(0.25, 0.85, length(v) * 1.25);
  color = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
