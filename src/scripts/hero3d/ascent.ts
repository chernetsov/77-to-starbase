import * as THREE from 'three';

const turbulence = /* glsl */ `
  float hash(vec2 p) {
    vec3 q = fract(p.xyx * vec3(0.1031, 0.1030, 0.0973));
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise2d(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
               mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
  }
  float billows(vec2 p) {
    mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
    return 0.56 * noise2d(p) + 0.28 * noise2d(m * p) + 0.16 * noise2d(m * m * p);
  }
`;

/** Bright individual exits, then a single turbulent, translucent column. Both layers share geometry. */
export function boosterExhaust(bells: [number, number, number][], bloomLayer: number) {
  const group = new THREE.Group();
  const jet = new THREE.CylinderGeometry(0.55, 0.67, 6, 12);
  jet.translate(0, -3.5, 0);
  const ribbon = new THREE.PlaneGeometry();
  const uTime = { value: 0 };
  const uClear = { value: 0 };

  function layer(order: number) {
    const uPower = { value: 0 };
    const common = {
      uniforms: { uTime, uPower, uClear },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    };
    const roots = new THREE.InstancedMesh(jet, new THREE.ShaderMaterial({
      ...common,
      // The end cap at the mouth of the bell faces away from a camera looking up.
      side: THREE.DoubleSide,
      forceSinglePass: true,
      vertexShader: /* glsl */ `
        varying float vD;
        void main() {
          vD = -position.y - 0.5;
          gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uPower;
        varying float vD;
        void main() {
          float core = exp(-vD * 3.4) + 0.05 * (1.0 - smoothstep(0.0, 6.0, vD));
          gl_FragColor = vec4(vec3(0.68, 0.58, 0.51) * core * uPower, 1.0);
        }`,
    }), bells.length);
    const m = new THREE.Matrix4();
    bells.forEach(([r, a, s], i) => roots.setMatrixAt(i, m.makeScale(s, s, s).setPosition(r * Math.cos(a), 0, r * Math.sin(a))));

    const column = new THREE.Mesh(ribbon, new THREE.ShaderMaterial({
      ...common,
      side: THREE.DoubleSide,
      forceSinglePass: true,
      vertexShader: /* glsl */ `
        varying vec2 vJet;
        void main() {
          // Turn about the thrust axis, not the screen vertical: the plume pitches with the stack.
          vec3 base = modelViewMatrix[3].xyz;
          vec3 axis = modelViewMatrix[1].xyz;
          vec3 across = normalize(cross(axis, base));
          float d = (1.0 - uv.y) * 225.0;
          float x = position.x * 56.0;
          vJet = vec2(x, d);
          gl_Position = projectionMatrix * vec4(base - axis * (d + 0.5) + across * x, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uPower, uClear;
        varying vec2 vJet;
        ${turbulence}
        void main() {
          float d = vJet.y;
          float mixing = smoothstep(0.0, 21.0, d);
          // Fast filaments over slower rolling eddies. The shear layer tears away in
          // pockets; keep the roots pinned to the bells even when the tail whips sideways.
          float t = uTime;
          vec2 flow = vec2(vJet.x * 0.21, d * 0.102 - t * 9.5);
          float roll = billows(vec2(d * 0.048 - t * 4.1, t * 2.7)) - 0.5;
          float shear = billows(flow * 0.82 + vec2(roll * 1.7, t * 1.4)) - 0.5;
          vec2 streak = vec2(vJet.x * 0.96, d * 0.18 - t * 24.0);
          float grain = billows(streak + vec2(shear * 3.0, roll)) - 0.5;
          float width = 4.5 + d * 0.062;
          float r = abs(vJet.x / width + mixing * (0.46 * roll + 0.59 * shear + 0.29 * grain));
          float edge = 1.0 - smoothstep(0.68 - mixing * 0.38, 1.0 + mixing * 0.29, r);
          float density = edge * max(0.0, 1.0 + mixing * (shear * 3.7 + grain * 1.9 + roll - 0.14));
          float hot = exp(-d * 0.13) * (1.0 - smoothstep(0.25, 1.0, r)) * (1.0 + grain * 0.7);
          vec3 tint = mix(vec3(1.0, 0.42, 0.14), vec3(0.9, 0.44, 0.38), uClear);
          vec3 light = vec3(1.0, 0.82, 0.62) * hot + tint * density * (1.0 - smoothstep(0.0, 225.0, d));
          gl_FragColor = vec4(light * uPower * mix(1.4, 0.21, uClear), 1.0);
        }`,
    }));
    for (const mesh of [roots, column]) {
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      group.add(mesh);
    }
    // Bloom the common column; blooming all 33 exits too erases the spaces between them.
    if (order > 0) column.layers.enable(bloomLayer);
    return (power: number) => {
      uPower.value = power;
      roots.visible = column.visible = power > 0.001;
    };
  }
  const under = layer(0);
  const over = layer(3);
  return {
    group,
    update(time: number, power: number, clear: number) {
      uTime.value = time;
      uClear.value = clear;
      under(power * (1 - clear));
      over(power * clear);
    },
  };
}

/** Brief condensation in the expansion behind the forward flaps. Integrate through a small volume
 * in stack space: the long lens sees the underside of the veil as well as the silhouette. */
export function buildCondensation(radius: number, sun: THREE.Vector3) {
  const noise = new THREE.Data3DTexture(Uint8Array.from({ length: 32 ** 3 }, () => Math.random() * 256), 32, 32, 32);
  noise.format = THREE.RedFormat;
  noise.wrapS = noise.wrapT = noise.wrapR = THREE.RepeatWrapping;
  noise.minFilter = noise.magFilter = THREE.LinearFilter;
  noise.needsUpdate = true;
  const uniforms = {
    uNoise: { value: noise },
    uTime: { value: 0 },
    uStrength: { value: 0 },
    uRadius: { value: radius },
    uSun: { value: sun },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    vertexShader: /* glsl */ `
      uniform vec3 uSun;
      varying vec3 vStart, vRay, vSun;
      void main() {
        vStart = position;
        vRay = position - inverse(modelViewMatrix)[3].xyz;
        vSun = uSun * mat3(modelMatrix);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform highp sampler3D uNoise;
      uniform float uTime, uStrength, uRadius;
      varying vec3 vStart, vRay, vSun;
      void main() {
        vec3 ray = normalize(vRay);
        // Jitter the sample positions to break up bands on the thin leading edge.
        float jitter = fract(52.982 * fract(dot(gl_FragCoord.xy, vec2(0.06711, 0.00584))));
        vec3 p = vStart + ray * jitter * 2.0;
        float alpha = 0.0;
        vec3 light = vec3(0.0);
        for (int i = 0; i < 32; i++, p += ray * 2.0) {
          float r = length(p.xz);
          float d = -p.y;
          if (r < uRadius || d < 0.0 || d > 40.0) break;
          if (r > 19.0) continue;
          vec3 q = (p + vec3(0.0, uTime * 20.0, 0.0)) * vec3(0.007, 0.004, 0.007);
          float n = texture(uNoise, q).r * 0.51 + texture(uNoise, q * 2.7).r * 0.3 + texture(uNoise, q * 6.1).r * 0.19;
          float front = d - (r - uRadius) * (3.7 - uStrength) + (n - 0.5) * 8.0;
          float shell = smoothstep(-1.0, 1.5, front) * (1.0 - smoothstep(2.0, 15.0, front));
          float a = shell * smoothstep(0.31, 0.76, n) * (1.0 - smoothstep(12.0, 19.0, r));
          a *= uStrength * 0.33 * (1.0 - alpha) * (1.0 - smoothstep(25.0, 40.0, d));
          float sun = smoothstep(-0.7, 0.8, dot(vSun.xz, p.xz / r));
          light += a * mix(vec3(0.61, 0.72, 0.87), vec3(1.15, 1.02, 0.91), sun);
          alpha += a;
        }
        gl_FragColor = vec4(light / max(0.001, alpha), alpha);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(38, 40, 38).translate(0, -20, 0), mat);
  mesh.renderOrder = 2;
  mesh.visible = false;
  return {
    mesh,
    update(time: number, mach: number) {
      const ease = THREE.MathUtils.smootherstep;
      const strength = ease(mach, 0.87, 0.99) * (1 - ease(mach, 1.0, 1.045));
      uniforms.uStrength.value = strength;
      uniforms.uTime.value = time;
      mesh.visible = strength > 0.001;
    },
  };
}
