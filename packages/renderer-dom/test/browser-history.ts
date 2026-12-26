import type { Page } from 'puppeteer-core';

type Check = (condition: boolean, name: string) => void;

export async function checkHistoryBranches(page: Page, check: Check) {
  const length = await page.evaluate(() => {
    window.gnehApp.story.reference('AdaptiveNetworks');
    window.gnehApp.story.reference('Outcomes');
    return history.length;
  });
  await page.goBack();
  await page.goBack();
  await page.waitForFunction(() => window.gnehApp.story.current === 'Primer');
  check(
    await page.evaluate((previous) => {
      const { story } = window.gnehApp;
      story.reference('AdaptiveNetworks');
      return !story.canForward && history.length === previous - 1 && location.hash === '#AdaptiveNetworks';
    }, length),
    'opinion Wiki: reopening a forward destination creates a fresh browser branch',
  );
  await page.evaluate(() => window.gnehApp.story.reference('Outcomes'));
  await page.goBack();
  await page.goBack();
  await page.waitForFunction(() => window.gnehApp.story.current === 'Primer');
  await page.locator('#wiki-navigation a[data-passage=ReadingMap]').click();
  await page.waitForFunction(() => window.gnehApp.story.current === 'ReadingMap');
  check(
    await page.evaluate(() => {
      window.gnehApp.story.reference('Outcomes');
      return location.hash === '#Outcomes' && window.gnehApp.story.current === 'Outcomes';
    }),
    'opinion Wiki: a sidebar visit discards stale forward URLs',
  );
  await page.goBack();
  await page.waitForFunction(() => window.gnehApp.story.current === 'ReadingMap');
  await page.evaluate(() => window.gnehApp.story.forward());
  await page.waitForFunction(() => location.hash === '#Outcomes');
  check(
    await page.evaluate(() => window.gnehApp.story.current === 'Outcomes' && !window.gnehApp.story.canForward),
    'opinion Wiki: runtime Forward traverses the remaining browser branch',
  );
  await page.goBack();
  await page.goBack();
  await page.waitForFunction(() => window.gnehApp.story.current === 'Primer');
}

export async function checkRestoredHistory(page: Page, check: Check) {
  await page.evaluate(() => {
    const { story } = window.gnehApp;
    story.reference('CaseNotes');
    story.reference('CaseNotes');
    story.navigate('OpenDoor');
    story.undo();
  });
  await page.goBack();
  check(
    await page.evaluate(() => {
      const { story } = window.gnehApp;
      return location.hash === '#CaseNotes' && story.referenceDepth === 1 && story.canForward;
    }),
    'snapshot: browser Back distinguishes repeated visits to the same URL after undo',
  );
  await page.goBack();
  check(
    await page.evaluate(() => {
      const { story } = window.gnehApp;
      return !location.hash && story.current === 'Start' && story.suspension?.resume.type === 'decision';
    }),
    'snapshot: browser Back restores the exact pending decision',
  );
  await page.goForward();
  await page.goForward();
  await page.evaluate(() => window.gnehApp.story.redo());
  const decision = () =>
    page.evaluate(() => {
      const { story } = window.gnehApp;
      return (
        !location.hash &&
        story.current === 'OpenDoor' &&
        story.state.trust === 2 &&
        story.state.notes.length === 2 &&
        !story.canBack &&
        !story.canForward
      );
    });
  await page.goBack();
  check(await decision(), 'snapshot: browser Back cannot reopen a discarded reference after redo');
  await page.goForward();
  check(await decision(), 'snapshot: browser Forward cannot replay a decision or its effects');
}

export async function checkRapidHistory(page: Page, check: Check) {
  await page.evaluate(() => {
    const { story } = window.gnehApp;
    story.reference('AdaptiveNetworks');
    story.reference('Outcomes');
    const saved = story.save();
    story.reference('ReadingMap');
    story.load(saved);
  });
  await page.goBack();
  check(
    await page.evaluate(() => {
      const { story } = window.gnehApp;
      return (
        story.current === 'AdaptiveNetworks' &&
        location.hash === '#AdaptiveNetworks' &&
        story.referenceDepth === 1 &&
        story.canForward
      );
    }),
    'opinion Wiki: browser Back follows the restored trail after loading a different visit',
  );
  await page.goForward();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const { story } = window.gnehApp;
        window.addEventListener('popstate', () => resolve(), { once: true });
        story.back();
        story.forward();
      }),
  );
  await page.waitForFunction(() => location.hash === '#Outcomes');
  check(
    await page.evaluate(() => window.gnehApp.story.current === 'Outcomes' && !window.gnehApp.story.canForward),
    'opinion Wiki: consecutive runtime Back and Forward settle on the last request',
  );
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const { story } = window.gnehApp;
        window.addEventListener('popstate', () => resolve(), { once: true });
        story.back();
        story.reference('ReadingMap');
      }),
  );
  check(
    await page.evaluate(() => {
      const { story } = window.gnehApp;
      return location.hash === '#ReadingMap' && story.current === 'ReadingMap' && !story.canForward;
    }),
    'opinion Wiki: a new visit during Back replaces the old forward branch',
  );
  await page.evaluate(() => {
    const { story } = window.gnehApp;
    story.back();
    story.back();
  });
  await page.waitForFunction(() => !location.hash);
  check(
    await page.evaluate(() => window.gnehApp.story.current === 'Primer' && !window.gnehApp.story.canBack),
    'opinion Wiki: consecutive runtime Back requests restore the original article',
  );
  await page.evaluate(() => {
    location.hash = '#ModelLab?label=invalid';
  });
  await page.waitForFunction(() => !location.hash);
  await page.evaluate(() => window.gnehApp.story.forward());
  await page.waitForFunction(() => location.hash === '#AdaptiveNetworks');
  check(
    await page.evaluate(() => window.gnehApp.story.current === 'AdaptiveNetworks'),
    'opinion Wiki: an invalid native link does not block later runtime traversal',
  );
  await page.evaluate(() => {
    const { story } = window.gnehApp;
    story.forward();
    story.back();
    location.hash = '#Recommendation';
  });
  await page.waitForFunction(() => location.hash === '#Recommendation' && history.state !== null);
  await page.goBack();
  check(
    await page.evaluate(
      () => window.gnehApp.story.current === 'AdaptiveNetworks' && location.hash === '#AdaptiveNetworks',
    ),
    'opinion Wiki: a native link during runtime Back preserves both visits',
  );
  await page.goBack();
  await page.waitForFunction(() => window.gnehApp.story.current === 'Primer');
}

export async function checkLongHistory(page: Page, check: Check) {
  await page.evaluate(() => {
    const { story } = window.gnehApp;
    // Chrome can evict browser entries while the runtime still has the full trail.
    for (let i = 0; i < 55; i++) story.reference('Notes');
    for (let i = 0; i < 55; i++) story.back();
    story.reference('End');
  });
  await page.waitForFunction(() => location.hash === '#End');
  check(
    await page.evaluate(() => window.gnehApp.story.current === 'End' && window.gnehApp.story.referenceDepth === 1),
    'starter: reaching the oldest browser entry does not strand later visits',
  );
}
