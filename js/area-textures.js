import * as THREE from 'three/webgpu';
import { texture, uniform } from 'three/tsl';

// Every area has textures of its own (where its kerbs and lanes are, how far off the shore is, the lettering of its signs),
// but all areas share one set of materials: a second area must not make the graphics card translate the shaders again.
// So the materials ask for an AreaTexture, and it finds out for every mesh it is drawn on which area that belongs to
// (userData.area, js/world.js). Two areas may be there at the same time, side by side.

class AreaTexture {
  constructor() {
    this.areas = new Map(); // area id -> { map, place }
    this.last = null;
    this.node = texture(new THREE.DataTexture(new Uint8Array(4), 1, 1)); // (set() puts the first real one here before any shader is made)
    /** Four numbers that go with the texture, for the shader. It has to use them: they are what brings the texture along */
    this.place = uniform(new THREE.Vector4(0, 0, 1, 1)).onObjectUpdate(({ object }) => {
      const own = this.areas.get(object?.userData.area) || this.last;
      if (!own) return undefined;
      this.node.value = own.map;
      return own.place;
    });
  }

  /** The texture of an area. `place`: [x, y, z, w] */
  set(id, map, place = [0, 0, 1, 1]) {
    this.drop(id);
    this.last = { map, place: new THREE.Vector4(...place) };
    this.areas.set(id, this.last);
    this.node.value = map;
  }

  drop(id) {
    const own = this.areas.get(id);
    if (!own) return;
    own.map.dispose();
    this.areas.delete(id);
    // (the shader that was made with it goes on knowing it: let go at least of what it was made from)
    if (own.map.isDataTexture) own.map.image = { width: own.map.image.width, height: own.map.image.height };
    if (this.last === own) this.last = [...this.areas.values()].at(-1) || null;
  }
}

export { AreaTexture };
