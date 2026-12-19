/* Halden Cross, live: the welcome card. Three rows, each beside a small still life from the same series as the
   walk-through's pictures: the ad screens, the people, the score. story.js hands in the pace and the line about the runs. */
const shot = name => new URL(`./shots/${name}.webp`, import.meta.url).href;

const ROWS = [
  ['screens', 'Three street advertising screens of different sizes, each showing a different picture: a coffee cup, a croissant, a bowl of noodles.',
    every => `<b>Eleven ad screens.</b> ${every}, the station’s whole diary goes to a model (SubQ Savant), and its answer sets what each screen shows. The notes on the page are that answer, untouched.`],
  ['people', 'Three glossy game pawns, blue, yellow and red, with a white die in front of them.',
    () => '<b>Invented people.</b> Each small figure is one simulated visit. A second model (SubQ Snap) returns the odds that they notice an ad and buy something; dice pick.'],
  ['score', 'A thick green ring, about four fifths closed, like a score ring that is nearly full.',
    () => '<b>Scores you can check.</b> Every new ad is scored before it airs, shown as rings. The page keeps two totals, with routing and without: the same days, people and dice. The gap between them is what we measure.'],
];

export function welcomeCard({ every, result }) {
  return `
    <div class="st-card">
      <p class="st-kicker"><span class="st-dot"></span>Halden Cross · on air</p>
      <h2>Watch a model route a station’s ads</h2>
      <ul class="st-facts">${ROWS.map(([name, alt, text]) => `<li><img class="st-shot" src="${shot(name)}" alt="${alt}" width="640" height="640" decoding="async"><p>${text(every)}</p></li>`).join('')}</ul>
      ${result ? `<p class="st-sofar">${result}</p>` : ''}
      <div class="st-actions">
        <button type="button" class="st-go" data-act="watch">Watch it live</button>
        <button type="button" class="st-how" data-act="how">How it works</button>
      </div>
    </div>`;
}
