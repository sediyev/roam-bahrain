// The first chapter: from the souq down to the boats
const START = { x: 41.5, z: -10.2, facing: -1.33 }; // looking down the lane to the sea

export async function create(tale) {
  const { walker, sky, camera } = tale, town = await tale.town(), souq = await tale.souq(), { heightAt } = await import('../land.js');
  const colliders = [...town.colliders, ...souq.colliders];
  return {
    enter() {
      tale.shade(colliders);
      walker.enter({ colliders, heightAt, may: (x, z) => heightAt(x, z) > -0.65 && Math.abs(z) < 110, start: START });
    },
    begin() { tale.hud.goal('Walk down to the sea'); },
    update(dt, elapsed) {
      walker.update(dt);
      souq.update(dt, elapsed, camera, walker);
    }
  };
}
