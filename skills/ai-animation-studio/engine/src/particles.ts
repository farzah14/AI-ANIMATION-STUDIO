import * as T from 'three';

export type ParticleMode = 'default' | 'cubic';
export type ParticleEffect = 'none' | 'dust' | 'rain' | 'spark';

export type ParticleSource = {
  position: {x: number; y: number; z: number};
  scale: number;
  kind?: string;
};

export type ParticleSystemOptions = {
  mode: ParticleMode;
  particleScale?: number;
  dustColor: T.ColorRepresentation;
  floorHeight?: (x: number, z: number, halfX: number, halfZ: number) => number;
};

export type ParticleUpdateParams = {
  effect: ParticleEffect;
  frame: number;
  startFrame: number;
  fps: number;
  source?: ParticleSource;
};

export type ParticleSystem = {
  mode: ParticleMode;
  sharedGeometry: T.BufferGeometry | null;
  dust: T.InstancedMesh<T.BufferGeometry, T.Material & {opacity: number}>;
  rain: T.InstancedMesh;
  spark: T.InstancedMesh;
  temp: T.Object3D;
  floorHeight?: ParticleSystemOptions['floorHeight'];
};

export const DUST_DURATION_SECONDS = 1.35;
export const DEFAULT_DUST_BASE_OPACITY = 0.34;
export const CUBIC_DUST_BASE_OPACITY = 0.56;

export function resolveParticleMode(geometry?: {mode?: string; terrainStyle?: string} | null): ParticleMode {
  return geometry?.mode === 'voxel' && geometry.terrainStyle === 'voxel-terraced' ? 'cubic' : 'default';
}

export function particleRng(index: number): number {
  return T.MathUtils.euclideanModulo(Math.sin(index * 35.91 + 61) * 18627, 1);
}

export function computeParticleCounts(particleScale?: number): {dust: number; rain: number; spark: number} {
  const scale = typeof particleScale === 'number' && Number.isFinite(particleScale)
    ? Math.max(0.25, Math.min(2, particleScale))
    : 1;
  return {
    dust: Math.max(8, Math.round(64 * scale)),
    rain: Math.max(8, Math.round(64 * scale)),
    spark: Math.max(8, Math.round(48 * scale)),
  };
}

export function createParticleSystem(options: ParticleSystemOptions): ParticleSystem {
  const counts = computeParticleCounts(options.particleScale);
  const cubic = options.mode === 'cubic';
  const sharedGeometry = cubic ? new T.BoxGeometry(1, 1, 1) : null;

  const rainGeometry = sharedGeometry ?? new T.SphereGeometry(1, 8, 6);
  const sparkGeometry = sharedGeometry ?? new T.OctahedronGeometry();
  const dustGeometry = sharedGeometry ?? new T.SphereGeometry(1, 8, 6);

  const rainMaterial = new T.MeshStandardMaterial({
    color: cubic ? '#84DFFF' : '#00A5FD',
    emissive: cubic ? '#1269AE' : '#004384',
    roughness: 0.23,
  });
  const sparkMaterial = cubic
    ? new T.MeshStandardMaterial({
        color: '#FFF39A',
        emissive: '#E6B830',
        emissiveIntensity: 0.55,
        roughness: 0.45,
        metalness: 0,
        toneMapped: false,
      })
    : new T.MeshBasicMaterial({color: '#FFF39A', toneMapped: false});
  const dustMaterial = cubic
    ? new T.MeshStandardMaterial({
        color: options.dustColor,
        roughness: 0.9,
        metalness: 0,
        transparent: true,
        depthWrite: false,
      })
    : new T.MeshBasicMaterial({
        color: options.dustColor,
        transparent: true,
        depthWrite: false,
      });

  const rain = new T.InstancedMesh(rainGeometry, rainMaterial, counts.rain);
  const spark = new T.InstancedMesh(sparkGeometry, sparkMaterial, counts.spark);
  const dust = new T.InstancedMesh<T.BufferGeometry, T.Material & {opacity: number}>(
    dustGeometry,
    dustMaterial,
    counts.dust,
  );

  rain.name = '~ParticlesRain';
  spark.name = '~ParticlesSpark';
  dust.name = '~ParticlesDust';
  rain.frustumCulled = spark.frustumCulled = dust.frustumCulled = false;
  rain.visible = spark.visible = dust.visible = false;
  dust.material.opacity = 0;

  return {
    mode: options.mode,
    sharedGeometry,
    dust,
    rain,
    spark,
    temp: new T.Object3D(),
    floorHeight: options.floorHeight,
  };
}

export function updateParticleSystem(system: ParticleSystem, params: ParticleUpdateParams): void {
  const fps = params.fps > 0 && Number.isFinite(params.fps) ? params.fps : 30;
  const sec = params.frame / fps;
  const rawAge = (params.frame - params.startFrame) / (fps * DUST_DURATION_SECONDS);
  const age = Math.max(0, Math.min(1, rawAge));
  const hasSource = Boolean(params.source);

  const plume = params.effect === 'dust' && hasSource;
  const water = params.effect === 'rain' && hasSource;
  const glint = params.effect === 'spark' && hasSource;
  const baseDustOpacity = system.mode === 'cubic' ? CUBIC_DUST_BASE_OPACITY : DEFAULT_DUST_BASE_OPACITY;

  system.dust.visible = plume && rawAge >= 0 && rawAge < 1;
  system.dust.material.opacity = system.dust.visible ? baseDustOpacity * (1 - age) : 0;
  system.rain.visible = water;
  system.spark.visible = glint;

  if (!params.source || (!system.dust.visible && !water && !glint)) return;

  const pos = params.source.position;
  const scale = params.source.scale;
  const fx = plume ? system.dust : water ? system.rain : system.spark;
  const temp = system.temp;
  const cubic = system.mode === 'cubic';
  const floorHeight = cubic ? system.floorHeight : undefined;

  temp.rotation.set(0, 0, 0);

  for (let k = 0; k < fx.count; k++) {
    const v = (sec * 1.45 + particleRng(k)) % 1;
    const phase = k * 2.4 + sec * 1.3;
    const x = pos.x + (particleRng(k + 100) - 0.5) * 1.31 * scale;

    if (plume) {
      const radius = scale * (0.16 + (1.1 + particleRng(k)) * Math.sqrt(age));
      const arc = Math.sin(age * Math.PI);
      temp.position.set(
        pos.x + radius * Math.cos(k * 2.4),
        pos.y + 0.05 + (0.14 + 0.32 * particleRng(k + 70)) * arc,
        pos.z + radius * Math.sin(k * 2.4),
      );
      if (cubic) {
        const edge = scale * (0.14 + 0.22 * particleRng(k + 21)) * (arc ** 0.6);
        temp.scale.set(edge, edge, edge);
      } else {
        temp.scale.set(0.26, 0.14, 0.19).multiplyScalar(scale * (0.3 + particleRng(k + 21)) * (arc ** 0.6));
      }
    } else if (water) {
      temp.position.set(
        x,
        Math.max(0.15, pos.y - 0.24 * scale) * (1 - v),
        pos.z + (particleRng(k + 200) - 0.42) * scale,
      );
      if (cubic) {
        temp.scale.set(0.072, 0.18 + 0.20 * particleRng(k), 0.072);
      } else {
        temp.scale.set(0.025, 0.05 + 0.065 * particleRng(k), 0.025);
      }
    } else {
      const r = (0.44 + 0.64 * particleRng(k + 90)) * scale;
      const pulse = Math.sin(v * Math.PI) ** 5;
      temp.position.set(
        pos.x + Math.sin(phase) * r,
        pos.y + (params.source.kind === 'cloud' ? 0 : 0.61 * scale) + Math.cos(phase) * r,
        pos.z + 0.54 * scale,
      );
      if (cubic) {
        const edge = (0.09 + 0.05 * particleRng(k + 33)) * pulse;
        temp.scale.set(edge, edge, edge);
      } else {
        temp.scale.set(0.054, 0.122, 0.046).multiplyScalar(pulse);
      }
    }

    if (floorHeight && temp.scale.y > 0) {
      const floor = floorHeight(Math.fround(temp.position.x), Math.fround(temp.position.z),
        Math.fround(temp.scale.x) / 2, Math.fround(temp.scale.z) / 2);
      const restingCenter = floor + Math.fround(temp.scale.y) / 2 + 0.00001;
      if (water) {
        const travel = Math.max(0.15, pos.y - 0.24 * scale - restingCenter);
        temp.position.y = restingCenter + travel * (1 - v);
      } else if (Math.fround(temp.position.y) < restingCenter) {
        // A buried dust or spark instance disappears until its trajectory clears the riser.
        temp.scale.set(0, 0, 0);
      }
    }

    temp.updateMatrix();
    fx.setMatrixAt(k, temp.matrix);
  }
  fx.instanceMatrix.needsUpdate = true;
}
