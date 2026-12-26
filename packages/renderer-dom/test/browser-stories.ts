import type { Page } from 'puppeteer-core';

type Check = (condition: boolean, name: string) => void;

type Aria = (role: string, label: string) => string;

export async function checkStarter(page: Page, check: Check, aria: Aria) {
  check(
    (await page.$eval('h1', (node) => node.textContent)) === 'A new story',
    'starter: Vite compiles the configured story graph',
  );
  check(
    await page.evaluate(
      () =>
        document.querySelector('.gneh-app').dataset.links === 'reference' &&
        document.querySelector('article a[href="#End"]') &&
        !window.gnehApp.story.suspension,
    ),
    'starter: presentation starts from application-owned options',
  );
  check(
    await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement).backgroundColor;
      return root === getComputedStyle(document.body).backgroundColor && root !== 'rgba(0, 0, 0, 0)';
    }),
    'starter: presentation colors the complete page',
  );
  check(
    (await page.$eval('article', (node) => node.getBoundingClientRect().width)) > 800,
    'starter: story content is not capped at 800 pixels',
  );
  await page.locator(aria('button', 'Visit again')).click();
  check(
    await page.evaluate(() => window.gnehApp.story.state.visits === 1 && !window.gnehApp.story.canUndo),
    'starter: action updates state without an undo checkpoint',
  );
  await page.locator(aria('button', 'Save')).click();
  await page.locator(aria('button', 'Visit again')).click();
  await page.locator(aria('button', 'Load')).click();
  check(
    await page.evaluate(() => window.gnehApp.story.state.visits === 1),
    'starter: editable template save/load controls work',
  );
  await page.select('select[name="flow"]', 'current');
  await page.select('select[name="undo"]', 'decision');
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle0' }),
    page.locator('button[type="submit"]').click(),
  ]);
  check(
    await page.evaluate(
      () =>
        window.gnehApp.story.state.visits === 0 &&
        window.gnehApp.story.suspension?.resume.type === 'manual' &&
        !document.querySelector('article .gneh-button') &&
        getComputedStyle(document.body).backgroundColor === 'rgb(16, 23, 39)',
    ),
    'starter: combining current-beat flow with references starts fresh and defers later content',
  );
  await page.locator('article a[href="#Notes"]').click();
  await page.waitForFunction(() => window.gnehApp.story.current === 'Notes');
  check(
    await page.evaluate(() => document.querySelector('article').textContent.includes('always empty')),
    'starter: the join marker keeps paragraphs on one beat',
  );
  await page.locator(aria('button', 'Back')).click();
  await page.waitForFunction(() => window.gnehApp.story.current === 'Start');
  check(
    await page.evaluate(
      () => !window.gnehApp.story.canUndo && window.gnehApp.story.suspension?.resume.type === 'manual',
    ),
    'starter: closing notes restores the pending step without a decision checkpoint',
  );
  await page.locator(aria('button', 'Continue reading')).click();
  check(
    await page.evaluate(
      () => !document.querySelector('article h1') && Boolean(document.querySelector('article .gneh-button')),
    ),
    'starter: current projection shows only the next beat',
  );
}

export async function checkPlayground(page: Page, check: Check, aria: Aria) {
  check(
    (await page.$eval('#story h1', (node) => node.textContent)) === 'The House at the End of Night',
    'playground: production HTML boots the Inkdown entry passage',
  );
  await page.locator(aria('button', 'Steep the midnight tea')).click();
  check(
    await page.evaluate(() => window.gnehApp.story.state.hasTea === true && window.gnehApp.story.state.warmth === 1),
    'playground: Inkdown actions update the shared story state',
  );
  await page.$eval('#story a[href="#FieldNotes"]', (link) => link.scrollIntoView({ block: 'center' }));
  await page.locator('#story a[href="#FieldNotes"]').click();
  await page.waitForFunction(() => window.gnehApp.story.current === 'FieldNotes');
  await page.locator('#back').click();
  await page.waitForFunction(() => window.gnehApp.story.current === 'Start');
  await page.locator('#story button.gneh-choice::-p-text(Enter the reading room)').click();
  check(
    (await page.$eval('#story h1', (node) => node.textContent)) === 'The room that reads you',
    'playground: production HTML navigates into Karlowe',
  );
  check(
    await page.evaluate(() => !document.querySelector('#story').textContent.includes('charcoal star-map')),
    'playground: the Karlowe reading boundary defers later markup',
  );
  await page.locator('#next').click();
  check(
    await page.evaluate(() => document.querySelector('#story').textContent.includes('charcoal star-map')),
    'playground: Karlowe resumes at the named hook',
  );
  await page.locator('#story button.gneh-choice::-p-text(Return to the entrance)').click();
  await page.locator('#story button.gneh-choice::-p-text(Enter the vault)').click();
  check(
    (await page.$eval('#story', (node) => node.textContent)).includes('The guest beneath the stairs'),
    'playground: production HTML navigates into Sugarcast',
  );
  await page.locator('#next').click();
  check(
    await page.evaluate(() => document.querySelector('#story').textContent.includes('At the foot of the stairs')),
    'playground: Sugarcast continues through the same reading symbol',
  );
  await page.setViewport({ width: 390, height: 844 });
  check(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    'playground: story chrome has no horizontal overflow on a narrow screen',
  );
}

export async function checkSnapshot(page: Page, check: Check) {
  check(
    (await page.$eval('#story h1', (node) => node.textContent)) === 'No Clean Getaway',
    'snapshot: production HTML boots the visual-novel entry passage',
  );
  check(
    await page.evaluate(
      () =>
        document.querySelector('#story').textContent.includes('gives up.') &&
        !document.querySelector('#story').textContent.includes('Lenora Vale') &&
        !document.querySelector('#story .gneh-choice'),
    ),
    'snapshot: chapter card, title and the complete opening paragraph share the first beat',
  );
  await page.locator('#next').click();
  const savedBeat = await page.$eval('#story', (node) => node.textContent);
  await page.keyboard.press('s');
  await page.locator('#next').click();
  check(
    (await page.$eval('#story', (node) => node.textContent)).includes('Neither of you owns a cat.'),
    'snapshot: clicking Next advances exactly once',
  );
  await page.keyboard.press('l');
  check(
    (await page.$eval('#story', (node) => node.textContent)) === savedBeat,
    'snapshot: quick load restores the exact line within a passage',
  );
  const group = await page.evaluate(() => {
    const next = document.querySelector('#next');
    const beats = [];
    for (let step = 0; step < 10 && !next.disabled; step++) {
      next.click();
      beats.push(document.querySelector('#story').textContent);
    }
    return {
      beats,
      decisions: document.querySelectorAll('#story button.gneh-choice').length,
      advanced: window.gnehApp.story.advance(),
      canUndo: window.gnehApp.story.canUndo,
    };
  });
  check(
    group.beats.length === 5 &&
      group.beats[1].includes('I saw the curtain') &&
      group.beats[2].includes('Only people I like') &&
      group.beats.at(-1).includes('This is the first decision') &&
      group.decisions === 3 &&
      !group.advanced &&
      !group.canUndo,
    'snapshot: seven beats end at three grouped choices with no empty advance or resume checkpoints',
  );
  await page.locator('#story button.gneh-choice::-p-text(Open the door)').click();
  check(
    await page.evaluate(() => window.gnehApp.story.current === 'OpenDoor' && window.gnehApp.story.state.trust === 2),
    'snapshot: selecting a decision applies the target’s entry effects',
  );
  await page.keyboard.press('ArrowLeft');
  check(
    await page.evaluate(
      () =>
        window.gnehApp.story.current === 'Start' &&
        window.gnehApp.story.state.trust === 0 &&
        document.querySelectorAll('#story button.gneh-choice').length === 3,
    ),
    'snapshot: undo rewinds the decision and restores its choice group',
  );
}
