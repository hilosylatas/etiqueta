<picture>
  <source media="(prefers-color-scheme: dark)"
          srcset="https://github.com/user-attachments/assets/91ae8555-1a1b-40e2-b723-f7a121d7d019">
  <img alt="Etiqueta: nutrition label for lata"
       src="https://github.com/user-attachments/assets/41a1d5f2-9deb-44c9-9daa-32a137ff6574"
       width="360">
</picture>

# etiqueta

**etiqueta** is the "label" on the can in **Hilos y Latas** ("strings and cans"). It shows what an agent wants to send through [lata](https://github.com/hilosylatas/lata), with every recipient and text, so that you can check it before you approve. It also asks you before agents can read texts from someone who isn't in your contacts. You can add it to your iPhone's Home Screen, where it is called lata, and approve there.

> **Status: early development.** The page is live at [e.hilosylatas.dev](https://e.hilosylatas.dev/), and shows something only once you [connect your phone](https://github.com/hilosylatas/lata/blob/main/docs/configuration.md#approve-from-your-phone).

It is in English, Spanish, French and Simplified Chinese, and uses the same language as lata on your Mac.

Your iPhone needs iOS 17.2 or later. With an older one, the page only says that it can't open.

## How it works

```mermaid
flowchart LR
    subgraph mac["Your Mac"]
        lata["<b>lata</b><br/>encrypts the texts,<br/>checks your signature"]
    end
    push["<b>Apple's push service</b><br/>can't read it"]
    hilo["<b>hilo</b><br/>passes things on,<br/>but can't read the texts<br/>or approve them"]
    subgraph phone["Your phone"]
        app["<b>etiqueta</b><br/>checks, decrypts<br/>and shows the texts"]
    end
    lata -- "1. notification, with the key" --> push --> app
    lata -- "2. encrypted texts" --> hilo --> app
    app -- "3. your signature" --> hilo --> lata
```

1. lata encrypts what is waiting with a new key, and sends your phone a notification. The key is inside, encrypted to your phone.
2. The app gets the encrypted texts from your [hilo](https://github.com/hilosylatas/hilo), checks that they are exactly what lata encrypted, and decrypts them.
3. You approve with a passkey. It signs the hash of the encrypted texts, so it approves exactly what you saw. lata checks the signature on your Mac. Cancelling doesn't take the passkey, only a proof made with the key from the notification.
4. While the screen is open, the app asks lata every 4 seconds how many of the texts were sent. It doesn't keep this, so if you close the app, ask your agent how it went, or check on your Mac.

When an agent asks to read someone's texts, the same steps carry their number or email, how often they wrote and when, but not what they wrote. There is nothing to follow afterwards.

hilo can be reached from the internet, so lata doesn't trust it to show you what is waiting. That is why this page is separate. For the reasoning, see [lata's design](https://github.com/hilosylatas/lata/blob/main/docs/design.md#approval-from-a-phone).

A link looks like this. Browsers don't send the part after the `#` to any server.

```
https://e.hilosylatas.dev/#<format>/<your hilo>/<hash of the encrypted texts>/<key>
```

## Security

- **hilo can't read, change or approve the texts.** It doesn't have the key or your passkey, and the page refuses anything that doesn't match the hash.
- **hilo can't fake success.** The app says "Approved", "Sent" or "Cancelled" only if the result has lata's proof. It says that the phone is connected only once a notification from lata does, because hilo can't send one. hilo could still lose your answer, or say falsely that it failed, or that this phone was already disconnected. The app then tells you to check on your Mac.
- **Seeing the QR code isn't enough to connect a phone.** lata sends each phone that uses it a code, and you type yours on the Mac. The app shows the code only if lata got this phone's own passkey, so nobody can put theirs in its place.
- **You do trust whoever publishes the page.** They can't approve without you, but they could change it to show a false list, or to leak what you open. To avoid that, host your own copy.
- **Characters that can't be seen are marked,** such as `U+200B`, so that an agent can't hide those in a text you approve. This doesn't catch everything: letters that look alike, or extra spaces, aren't marked.
- **Nothing is cut off without a sign.** If a name or text can't fit on your screen, the page shows a warning instead of the batch, and you can't approve it there.
- **In a browser, the page stores nothing,** but a link that you open there stays in your browser's history.
- **The app stores little:** the link to the latest batch, until you answer it or the app finds that it is gone, when that notification was sent and arrived, when a test notification last arrived, the hostname of your hilo, also before it knows that connecting worked, the name, phone numbers and emails on your own card in Contacts, which its settings show, a key that can only disconnect this phone, which connection that is, for the last few attempts to connect that lata hasn't confirmed, when they began, the code to type on your Mac, and the ID and public key of the passkey that it is for, whether connecting again dropped a request, whether your Mac connected another phone and not this one, and the language that lata used last.
- hilo stops providing the texts once you approve or cancel them, or they expire. Someone who saved the encrypted texts before that, and later gets the link, could read them.
- The page's host and your hilo's relay can see your IP address.
- The page loads nothing from other sites. Its only dependency is a copy of [i18next](https://www.i18next.com), for texts in different languages. A test checks that it is exactly the one from npm. Its content security policy allows connections to any https address, because everyone's hilo has a different one. GitHub Pages can't send the header that stops other sites from framing the page, so the page refuses to show anything inside a frame, and lata refuses a signature made in one.

## Host your own copy

Publish the `site` folder on any static host with https. On GitHub Pages, fork this repo, enable workflows in its Actions tab, and choose "GitHub Actions" as the source in the Pages settings, where you can also set your own domain. Then run the "Site" workflow on the main branch. It also runs whenever main changes, and publishes only if the tests pass. After that, set [`LATA_APPROVAL_PAGE`](https://github.com/hilosylatas/lata/blob/main/docs/configuration.md) to its address. A passkey works only on the site where it was created, so if the address changes, connect your phone again.

## Development

You need Node 26. The browser tests also need Chrome, and are skipped without it.

```sh
npm ci
npm test
npm run preview   # opens the page in Chrome with made-up texts
npm run preview -- sender   # the same, with a sender to allow
npm run preview -- settings   # the app's settings
npm run preview -- code   # connecting: also wait, and unsure if no reply came
npm run translations -- en   # lists what the page says, for translators
```

If you're using a coding agent, it should read [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE)
