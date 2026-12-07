import { Pushee } from '@pushee/capacitor';

const $ = (id: string) => document.getElementById(id) as HTMLElement;
const log = (line: string) => {
  $('log').textContent = `${new Date().toLocaleTimeString()} ${line}\n${$('log').textContent ?? ''}`;
};
const refresh = async () => {
  $('subscriber').textContent = (await Pushee.getSubscriberId()) ?? 'not registered yet';
};

// Listeners first: the open that launched the app is delivered to the first listener.
Pushee.addNotificationOpenedListener(({ notification, actionId }) => {
  log(`opened: ${notification.title ?? notification.notificationId}${actionId ? ` via ${actionId}` : ''}`);
  // `deep_link` is the example's own data key, not a Pushee field.
  const link = notification.data.deep_link;
  if (link) window.location.href = link;
});
Pushee.addNotificationReceivedListener((n) => log(`received: ${n.title ?? '(no title)'}`));
Pushee.inAppMessages.addClickListener(({ messageId, buttonId, action }) => log(`in-app click: ${messageId} ${buttonId} ${action.type}`));

const run = (id: string, label: string, fn: () => Promise<unknown>) => {
  $(id).addEventListener('click', async () => {
    try {
      log(`${label}: ${JSON.stringify(await fn()) ?? 'ok'}`);
    } catch (e) {
      log(`${label} failed: ${(e as Error).message}`);
    }
    await refresh();
  });
};

run('permission', 'permission', () => Pushee.requestPermission());
run('login', 'login', () => Pushee.login(($('external-id') as HTMLInputElement).value));
run('logout', 'logout', () => Pushee.logout({ removeTags: ['plan'] }));
run('tags', 'tags', () => Pushee.setTags({ plan: 'pro', level: 7 }));
run('event', 'trackEvent', () => Pushee.trackEvent('purchase', { sku: 'A-1' }, 9.99));
run('consent', 'consent', () => Pushee.setConsentGiven(true));
run('in-app-trigger', 'addTrigger', () => Pushee.inAppMessages.addTrigger('level', 7));
run('in-app-event', 'triggerEvent', () => Pushee.inAppMessages.triggerEvent('checkout_done'));

await Pushee.init({ appKey: 'pk_your_public_app_key' });
await refresh();
