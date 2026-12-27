import * as THREE from 'three/webgpu';
import { exp, float, mix, output, renderGroup, uniform, vec3 } from 'three/tsl';

// What the water does to everything seen in it: it swallows red first, then green, and fills with its own blue-green light. It takes
// the place of the haze in the air (sky.js asks for it in every material, so that going under needs no new shaders).

const under = uniform(0).setGroup(renderGroup); // 0 in the air, 1 with the eyes under water
const tint = uniform(new THREE.Color(0x2f7f88)).setGroup(renderGroup), loss = uniform(new THREE.Vector3(0.16, 0.055, 0.045)).setGroup(renderGroup); // by channel, per metre

/** air: the picture through the haze; dist: metres to what is seen */
function throughWater(air, dist) {
  const clear = exp(loss.mul(dist).negate());
  return mix(air, output.rgb.mul(clear).add(vec3(tint).mul(float(1).sub(clear))), under);
}

const setUnder = (on) => { under.value = on ? 1 : 0; };

export { setUnder, throughWater, tint, loss };
