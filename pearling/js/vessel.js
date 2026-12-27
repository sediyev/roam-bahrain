import * as THREE from 'three/webgpu';
import { BOATS, boatGeometry, deckHeight } from './boats.js';
import { createPeople } from './people.js';
import { periodMaterial } from './engine/surfaces.js';

// The boat of the story, the sambuk one sails and dives from. Everything aboard is a child of `frame`, whose metres are the boat's
// own: the bow along +x, starboard +z, height 0 the water line.

/** sail: 'set' | 'hoisted' | 'lowered'; crew: a cast for people.js in the boat's metres (facing PI / 2 looks to the bow) */
function createVessel({ type = 'sambuk', sail = 'set', crew = [], anchored = false } = {}) {
  const frame = new THREE.Group(), material = periodMaterial({ moving: true });
  frame.name = 'Vessel';
  const hull = new THREE.Mesh(boatGeometry(type, sail, 0, anchored).near, material);
  hull.name = type;
  hull.castShadow = hull.receiveShadow = true;
  frame.add(hull);
  const deckAt = (x, z) => deckHeight(type, x, z);
  const people = crew.length ? createPeople(crew, { heightAt: deckAt, material, frame }) : null;
  if (people) frame.add(people.group);
  const { length, beam } = BOATS[type];
  return {
    frame, hull, people, deckAt, length, beam,
    x: 0, z: 0, turn: 0, heave: 0, pitch: 0, roll: 0, // turn: the bearing of the bow, 0 = +x, PI / 2 = +z; roll > 0: over to starboard
    /** Lets the sea lift, pitch and roll it; heel: rad the wind presses it over */
    ride(dt, sea, heel = 0) {
      const c = Math.cos(this.turn), s = Math.sin(this.turn), at = (along, across) => sea.heightAt(this.x + c * along - s * across, this.z + s * along + c * across);
      const fore = (at(5, 0) + at(2.5, 0)) / 2, aft = (at(-5, 0) + at(-2.5, 0)) / 2, right = at(0, 2), left = at(0, -2), k = 1 - Math.exp(-dt / 0.35);
      this.heave += ((fore + aft + right + left) / 4 - this.heave) * k;
      this.pitch += (Math.atan2(fore - aft, 7.5) * 0.8 - this.pitch) * k;
      this.roll += (heel - Math.atan2(right - left, 4) * 0.6 - this.roll) * k;
    },
    update(dt, elapsed, camera, sea) {
      frame.position.set(this.x, this.heave, this.z);
      frame.rotation.set(this.roll, -this.turn, this.pitch, 'YZX');
      frame.updateMatrixWorld(true);
      sea?.setHull(this);
      people?.update(dt, elapsed, camera);
    }
  };
}

export { createVessel };
