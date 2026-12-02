// Synthetic source and display-regex output; no host data or network required.
export const content = `The lantern lights the path.
<sola_easel>
Amber horizon
Silver river
</sola_easel>
<char_matrix>
Courage steady
Focus rising
</char_matrix>
The gate opens quietly.`;

export const rendered = `<article class="sola-hud">
  <h2>Journey overview</h2>
  <p>The lantern lights the path.</p>
  <section class="sola-card-easel"><h3>Canvas</h3><p>Silver river</p><p>Amber horizon</p></section>
  <h3>Current conditions</h3>
  <section class="sola-card-matrix"><h3>Attributes</h3><p>Focus: <b>Focus rising</b></p><p>Resolve: <b>Courage steady</b></p></section>
  <p>The gate opens quietly.</p>
</article>`;

export const outside = ['Journey overview', 'The lantern lights the path.', 'Current conditions', 'The gate opens quietly.'];
