import * as THREE from 'three/webgpu';

// Chase, action, cockpit, fixed-location and aerial cameras, with mouse/touch orbit and zoom.

// The camera menu lists these in this order, the scenic views only in their `area`, and the first six there have the keys 5
// to 0 (js/main.js). The scenic views stand at `from` and look at `look`, drifting `sway` metres (x, z) either way at
// `pace` radians a second.
const CAMERA_PRESETS = [
  { id: 'chase',      name: '3rd-Person Chase',       category: 'follow', fov: 56 },
  { id: 'action',     name: 'Low-Angle Action',       category: 'follow', fov: 60 },
  { id: 'pov',        name: 'First-Person / Cockpit', category: 'follow', fov: 68 },
  // On the green in front of the gate
  { id: 'bab',        name: 'Bab Al Bahrain',         category: 'scenic', area: 'manama', fov: 50,
    from: [-24, 3.2, -52], look: [4, 5.5, -2], sway: [1.5, 0], pace: 0.25 },
  // From the north-west, across the King Faisal Highway
  { id: 'worldTrade', name: 'World Trade Center',     category: 'scenic', area: 'manama', fov: 58,
    from: [380, 14, -840], look: [580, 108, -627], sway: [2.5, 2.5], pace: 0.22 },
  // Over the creek, towards the Four Seasons on its island
  { id: 'bahrainBay', name: 'Bahrain Bay',            category: 'scenic', area: 'manama', fov: 50,
    from: [330, 18, -1130], look: [618, 112, -1459], sway: [6, 5], pace: 0.18 },
  // From the shore opposite: the hotel's gate over its island
  { id: 'fourSeasons', name: 'Four Seasons',          category: 'scenic', area: 'manama', fov: 54,
    from: [735, 6, -1185], look: [620, 88, -1459], sway: [5, 3], pace: 0.18 },
  // Low over the lagoon: the shell above the thin roof, the museum's blocks on the left
  { id: 'theatre',    name: 'National Theatre',       category: 'scenic', area: 'manama', fov: 34,
    from: [2560, 10, -1000], look: [2310, 12, -930], sway: [6, -2], pace: 0.18 },
  { id: 'museum',     name: 'National Museum',        category: 'scenic', area: 'manama', fov: 42,
    from: [2432, 7, -868], look: [2290, 5, -782], sway: [4, 8], pace: 0.18 },
  // Over the sea by Reef Island: the Financial Harbour on the right, the World Trade Center ahead, the bay on the left
  { id: 'skyline',    name: 'Skyline from the Sea',   category: 'scenic', area: 'manama', fov: 46,
    from: [-620, 14, -1180], look: [100, 100, -740], sway: [18, -29], pace: 0.12 },
  { id: 'fort', name: 'Bahrain Fort', category: 'scenic', area: 'seef', fov: 50,
    from: [-5420, 20, 138], look: [-5525, 8, 70], sway: [3, -4], pace: 0.16 },
  { id: 'fateh', name: 'Al Fateh Grand Mosque', category: 'scenic', area: 'adliya', fov: 52,
    from: [2392, 8, 1592], look: [2272, 25, 1664], sway: [2.5, 1.5], pace: 0.2 },
  { id: 'isaHouse', name: 'Shaikh Isa House', category: 'scenic', area: 'muharraq', fov: 55,
    from: [3752, 3.2, -2168], look: [3722, 7, -2197], sway: [1.2, 0.4], pace: 0.2 },
  { id: 'aradFort', name: 'Arad Fort', category: 'scenic', area: 'arad', fov: 55,
    from: [5108, 4, -1998], look: [5152, 4, -2042], sway: [1, 1], pace: 0.2 },
  { id: 'airport', name: 'Airport', category: 'scenic', area: 'airport', fov: 54,
    from: [5503, 24, -3306], look: [5449, 14, -3464], sway: [4, 3], pace: 0.16 },
  { id: 'riffaFort', name: 'Riffa Fort', category: 'scenic', area: 'riffa', fov: 52,
    from: [-1198, 3.4, 12906], look: [-1262, 5, 12880], sway: [1, 2], pace: 0.2 },
  { id: 'circuit', name: 'Circuit from above', category: 'scenic', area: 'circuit', fov: 58,
    from: [-6760, 230, 22700], look: [-6330, 0, 22250], sway: [14, 10], pace: 0.12 },
  { id: 'sakhirTower', name: 'Sakhir Tower', category: 'scenic', area: 'circuit', fov: 56,
    from: [-6366, 9, 22088], look: [-6401, 20, 21996], sway: [2, 1], pace: 0.2 },
  { id: 'treeOfLife', name: 'Tree of Life', category: 'scenic', area: 'treeoflife', fov: 60,
    from: [722, 5.4, 26593], look: [738, 7.6, 26577], sway: [1.2, 1], pace: 0.2 },
  { id: 'causeway', name: 'Causeway', category: 'scenic', area: 'causeway', fov: 60,
    from: [-22450, 3, 5850], look: [-22560, 2, 5790], sway: [3, 1], pace: 0.18 },
  { id: 'island', name: 'Border island', category: 'scenic', area: 'causeway', fov: 58,
    from: [-24250, 60, 5850], look: [-24700, 18, 5540], sway: [10, 6], pace: 0.14 },
  { id: 'drone',      name: 'Auto-Director Aerial',   category: 'scenic', fov: 50 }
];

/** The cameras there are in an area (its id) */
const camerasIn = (area) => CAMERA_PRESETS.filter((preset) => !preset.area || preset.area === area);

// Degrees the chase & action cameras widen their field of view by per m/s, and at most (reached at 40 m/s, a little
// over the taxi's top speed)
const SPEED_FOV = 0.35;
const SPEED_FOV_MAX = 14;

// A phone held upright. The field of view is a vertical one, so on a tall, narrow screen the car would fill the width
// (and reach under the controls), with little left of the street. From UPRIGHT.from (wider screens keep the views above
// exactly) down to UPRIGHT.to, width over height, the cameras ease into views of their own: further back, a wider field of
// view, and tilted so that the player stands `feet` of the way down the screen, above the thumbs.
const UPRIGHT = {
  from: 1.15, to: 0.5,
  chase: { fov: 11, distance: 1.5, height: 1.15, feet: 0.76 },
  action: { fov: 10, distance: 2.1, side: 0.95, height: 0.75, feet: 0.755 },
  pov: { fov: 14 },
  scenic: { fov: 9 }
};
// Metres from the middle of each to what is nearest to a camera behind it
const REAR = { person: 0.25, car: 2.45, cyclist: 0.9, helicopter: 3 };

class CameraSystem {
  constructor(domElement, controllerManager) {
    this.domElement = domElement;
    this.controllerManager = controllerManager;

    this.camera = new THREE.PerspectiveCamera(
      56,
      window.innerWidth / window.innerHeight,
      0.35,
      60000 // the country runs out 20-40 km to the hazy horizon (reversed float depth keeps the precision up close)
    );

    this.activePresetId = 'chase';
    this.orbitYawOffset = 0.0;
    this.orbitPitchOffset = 0.09;
    this.zoomMultiplier = 1.0;
    this.isDragging = false;
    this.userOrbitTimer = 0;

    this.currentPos = new THREE.Vector3();
    this.currentLookAt = new THREE.Vector3();
    this.initialized = false;

    // Follow cameras (chase / action) are smoothed relative to the followed entity, see update()
    this.followEntity = null;
    this.followOffset = new THREE.Vector3();
    this.followLookOffset = new THREE.Vector3();
    this.followBaseY = 0;
    this.smoothedSpeed = 0;
    this._desiredPos = new THREE.Vector3();
    this._desiredLook = new THREE.Vector3();

    this.bindPointerControls();
  }

  bindPointerControls() {
    const canvas = this.domElement;
    const pointers = new Map();
    canvas.style.touchAction = 'none';

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || pointers.size >= 2) return;
      // Only two touch pointers may share a gesture; mouse and pen drags stay independent.
      if (pointers.size && (e.pointerType !== 'touch' || pointers.values().next().value.type !== 'touch')) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
      canvas.setPointerCapture(e.pointerId);
      this.isDragging = true;
      this.userOrbitTimer = 4.0;
    });

    canvas.addEventListener('pointermove', (e) => {
      const pointer = pointers.get(e.pointerId);
      if (!pointer) return;
      e.preventDefault();
      const dx = e.clientX - pointer.x;
      const dy = e.clientY - pointer.y;
      const pair = pointers.size === 2 ? [...pointers.values()] : null;
      const previousDistance = pair ? Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y) : 0;
      pointer.x = e.clientX;
      pointer.y = e.clientY;

      if (pair) {
        const distance = Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y);
        if (previousDistance > 1 && distance > 1) {
          this.zoomMultiplier = Math.max(0.45, Math.min(2.4, this.zoomMultiplier * previousDistance / distance));
        }
      } else {
        this.orbitYawOffset -= dx * 0.0065;
        this.orbitPitchOffset = Math.max(-0.32, Math.min(0.68, this.orbitPitchOffset + dy * 0.005));
      }
      this.userOrbitTimer = 4.0;
    });

    const releasePointer = (id) => {
      if (!pointers.delete(id)) return;
      this.isDragging = pointers.size > 0;
      if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id);
    };
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      canvas.addEventListener(type, (e) => releasePointer(e.pointerId));
    }
    const clearPointers = () => {
      for (const id of pointers.keys()) releasePointer(id);
    };
    this._clearPointers = clearPointers;
    window.addEventListener('blur', clearPointers);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) clearPointers();
    });

    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.zoomMultiplier = Math.max(0.45, Math.min(2.4, this.zoomMultiplier + e.deltaY * 0.001));
    }, { passive: false });
  }

  setCameraPreset(presetId, snapImmediately = false) {
    const preset = CAMERA_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    this.activePresetId = preset.id;
    this.camera.fov = preset.fov + this.uprightFov(preset);
    this.camera.updateProjectionMatrix();
    if (snapImmediately) {
      this.initialized = false;
    }
  }

  applyGamepadInput(lookX, lookY, zoom, dt) {
    if (!(dt > 0) || !Number.isFinite(dt)) return;
    if (this.activePresetId !== 'chase' && this.activePresetId !== 'pov') return;
    // POV uses the orbit angles, but only chase renders a zoomed camera distance.
    if (this.activePresetId !== 'chase') zoom = 0;
    if (!lookX && !lookY && !zoom) return;
    this.orbitYawOffset -= lookX * 2.0 * dt;
    this.orbitPitchOffset = Math.max(-0.32, Math.min(0.68, this.orbitPitchOffset + lookY * 1.25 * dt));
    this.zoomMultiplier = Math.max(0.45, Math.min(2.4, this.zoomMultiplier + zoom * 0.9 * dt));
    this.userOrbitTimer = 4.0;
  }

  resetOrbit() {
    this.orbitYawOffset = 0;
    this.orbitPitchOffset = 0.09;
    this.zoomMultiplier = 1;
    this.userOrbitTimer = 0;
  }

  resetForTeleport() {
    // Arrive with a fresh chase view, without carrying a previous drive or gesture into the destination.
    this._clearPointers();
    this.isDragging = false;
    this.resetOrbit();
    this.smoothedSpeed = 0;
    this.followEntity = null;
    this.followOffset.set(0, 0, 0);
    this.followLookOffset.set(0, 0, 0);
    this.followBaseY = 0;
    this.setCameraPreset('chase', true);
  }

  getActivePreset() {
    return CAMERA_PRESETS.find((p) => p.id === this.activePresetId) || CAMERA_PRESETS[0];
  }

  onResize(width, height) {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  /** 0 on any screen about as wide as high or wider, up to 1 on a phone held upright */
  get upright() {
    return Math.max(0, Math.min(1, (UPRIGHT.from - this.camera.aspect) / (UPRIGHT.from - UPRIGHT.to)));
  }

  uprightFov(preset) {
    return this.upright * (UPRIGHT[preset.id] || UPRIGHT.scenic).fov;
  }

  /**
   * How high to look at `ahead` metres past the entity, seen from `back` metres behind it at height y, for its rear to
   * stand on the line `feet` of the way down the screen
   */
  uprightLook(entity, y, back, ahead, feet) {
    const down = Math.atan2(y - entity.position.y, Math.max(1, back - (REAR[entity.type] ?? 1)));
    const pitch = down - Math.atan((2 * feet - 1) * Math.tan(this.camera.fov * Math.PI / 360));
    return y - Math.tan(pitch) * (back + ahead);
  }

  update(dt, elapsed) {
    const entity = this.controllerManager.getActiveEntity();
    const desiredPos = this._desiredPos;
    const desiredLook = this._desiredLook;

    if (this.userOrbitTimer > 0 && !this.isDragging) {
      this.userOrbitTimer = Math.max(0, this.userOrbitTimer - dt);
    }

    if (!this.isDragging && this.userOrbitTimer <= 0 && Math.abs(entity.speed) > 0.5) {
      this.orbitYawOffset -= Math.round(this.orbitYawOffset / (Math.PI * 2)) * (Math.PI * 2);
      this.orbitYawOffset += (0.0 - this.orbitYawOffset) * (1 - Math.exp(-dt * 2.2));
    }

    // The follow cameras keep their distance and widen their field of view with speed instead, eased so that it
    // opens as the entity speeds up (and narrows as it slows down)
    this.smoothedSpeed += (Math.abs(entity.speed) - this.smoothedSpeed) * (1 - Math.exp(-dt * 3.0));
    const preset = this.getActivePreset();
    const speedFov = this.activePresetId === 'chase' || this.activePresetId === 'action'
      ? Math.min(SPEED_FOV_MAX, this.smoothedSpeed * SPEED_FOV) : 0;
    const fov = preset.fov + this.uprightFov(preset) + speedFov;
    if (Math.abs(this.camera.fov - fov) > 0.02) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }

    const totalYaw = entity.heading + this.orbitYawOffset;
    const upright = this.upright, tall = UPRIGHT[this.activePresetId];

    switch (this.activePresetId) {
      case 'chase': {
        // (someone on foot or on a bicycle is narrow enough to stay closer to)
        const back = (tall.distance - 1) * (entity.type === 'person' || entity.type === 'cyclist' ? 0.4 : 1);
        const dist = entity.chaseDistance * this.zoomMultiplier * (1 + back * upright);
        const height = entity.chaseHeight * this.zoomMultiplier * (1 + (tall.height - 1) * upright) + Math.sin(this.orbitPitchOffset) * dist * 0.85;
        const horizDist = Math.cos(this.orbitPitchOffset) * dist;

        desiredPos.set(
          entity.position.x - Math.sin(totalYaw) * horizDist,
          Math.max(0.65, entity.position.y + height),
          entity.position.z - Math.cos(totalYaw) * horizDist
        );

        // Looks past the entity along the camera's own orbit direction, so dragging the camera around keeps the
        // entity centred (without a drag that is straight ahead of it)
        const lookUpBias = entity.type === 'helicopter' ? 0.2 : (entity.type === 'car' ? 0.52 : 1.55);
        desiredLook.set(
          entity.position.x + Math.sin(totalYaw) * 5.2,
          entity.position.y + entity.cameraTargetOffset.y + lookUpBias,
          entity.position.z + Math.cos(totalYaw) * 5.2
        );
        if (upright) desiredLook.y += (this.uprightLook(entity, desiredPos.y, horizDist, 5.2, tall.feet) - desiredLook.y) * upright;
        break;
      }

      case 'action': {
        const sideOffset = (entity.type === 'car' ? 2.65 : (entity.type === 'helicopter' ? 4.2 : 0.95)) * (1 + (tall.side - 1) * upright);
        const backDist = (entity.type === 'car' ? 3.6 : (entity.type === 'helicopter' ? 8.5 : 2.8)) * (1 + (tall.distance - 1) * upright);
        const lowY = (entity.type === 'helicopter' ? entity.position.y + 1.2 : entity.position.y + 0.92) + tall.height * upright;

        desiredPos.set(
          entity.position.x - Math.sin(entity.heading) * backDist + Math.cos(entity.heading) * sideOffset,
          Math.max(0.55, lowY),
          entity.position.z - Math.cos(entity.heading) * backDist - Math.sin(entity.heading) * sideOffset
        );
        desiredLook.set(
          entity.position.x + Math.sin(entity.heading) * 3.2,
          entity.position.y + 1.05,
          entity.position.z + Math.cos(entity.heading) * 3.2
        );
        if (upright) desiredLook.y += (this.uprightLook(entity, desiredPos.y, backDist, 3.2, tall.feet) - desiredLook.y) * upright;
        break;
      }

      case 'pov': {
        let fwdOffset = 0.35;
        let eyeY = 1.68;
        if (entity.type === 'car') {
          fwdOffset = 0.55;
          eyeY = 1.52;
        } else if (entity.type === 'cyclist') {
          fwdOffset = 0.35;
          eyeY = 1.55;
        } else if (entity.type === 'helicopter') {
          fwdOffset = 1.65;
          eyeY = 1.65;
        }

        desiredPos.set(
          entity.position.x + Math.sin(entity.heading) * fwdOffset,
          entity.position.y + eyeY,
          entity.position.z + Math.cos(entity.heading) * fwdOffset
        );
        desiredLook.set(
          entity.position.x + Math.sin(totalYaw) * 40.0,
          entity.position.y + eyeY + Math.sin(-this.orbitPitchOffset) * 18.0 + 1.5,
          entity.position.z + Math.cos(totalYaw) * 40.0
        );
        break;
      }

      case 'drone': {
        // Round the towers between the harbour and the World Trade Center, inside the ring it flies
        const angle = elapsed * 0.07 + 0.65;
        const radius = 720.0 + Math.sin(elapsed * 0.23) * 140.0;
        const alt = 330.0 + Math.cos(elapsed * 0.19) * 90.0;
        desiredPos.set(
          Math.cos(angle) * radius + 200.0,
          alt,
          Math.sin(angle) * radius - 560.0
        );
        desiredLook.set(200.0, 110.0, -560.0);
        break;
      }

      default: {
        const { from, look, sway, pace } = preset;
        const drift = Math.sin(elapsed * pace);
        desiredPos.set(from[0] + sway[0] * drift, from[1], from[2] + sway[1] * drift);
        desiredLook.set(...look);
      }
    }

    if (!this.initialized || this.activePresetId === 'pov') {
      this.currentPos.copy(desiredPos);
      this.currentLookAt.copy(desiredLook);
      this.initialized = true;
      this.followEntity = null; // the follow cameras re-anchor from here
    } else if (this.activePresetId === 'chase' || this.activePresetId === 'action') {
      // Smoothed in the followed entity's frame rather than in world space. A world-space follower trails a moving
      // target by a distance that depends on the frame time (about speed x dt), so with uneven frame times the camera
      // surged back and forth behind an accelerating or fast car. Relative to the entity a steady drive keeps the
      // camera steady, while turns, orbit drags & zoom are still eased. The entity's height is eased in world space
      // (curbs, jumps, the helicopter climbing).
      if (this.followEntity !== entity) {
        // preset or mode switch: start from where the camera is and glide over to the new framing
        this.followEntity = entity;
        this.followBaseY = entity.position.y;
        this.followOffset.subVectors(this.currentPos, entity.position);
        this.followLookOffset.subVectors(this.currentLookAt, entity.position);
      }
      const k = 1 - Math.exp(-dt * 8.5), { controllerManager } = this;
      if (controllerManager.clearOfDecks) desiredPos.y = controllerManager.clearOfDecks(entity, desiredPos.x, desiredPos.y, desiredPos.z);
      this.followBaseY += (entity.position.y - this.followBaseY) * k;
      this.followOffset.lerp(desiredPos.sub(entity.position), k);
      this.followLookOffset.lerp(desiredLook.sub(entity.position), k);
      this.currentPos.set(entity.position.x, this.followBaseY, entity.position.z).add(this.followOffset);
      this.currentLookAt.set(entity.position.x, this.followBaseY, entity.position.z).add(this.followLookOffset);
      this.currentPos.y = Math.max(0.55, this.currentPos.y);
      if (controllerManager.clearOfDecks) this.currentPos.y = controllerManager.clearOfDecks(entity, this.currentPos.x, this.currentPos.y, this.currentPos.z);
    } else {
      this.followEntity = null;
      const k = 1 - Math.exp(-dt * 8.5);
      this.currentPos.lerp(desiredPos, k);
      this.currentLookAt.lerp(desiredLook, k);
    }

    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLookAt);
  }
}

export { CAMERA_PRESETS, CameraSystem, camerasIn };
