---
description: "Install HapiX, start the Hub and open your first coding session in a browser."
---

# Quick Start

Working on the source? [Set up a fork and run a component test](https://github.com/reasonss1/HapiX/blob/main/CONTRIBUTING.md#start-from-your-fork) without a Hub or agent account. For separate local ports and data, follow the [development guide (中文)](https://github.com/reasonss1/HapiX/blob/main/DEVELOPMENT.md#本地联调).

<Steps>

## Install HapiX

[Build the HapiX executable](./installation.md#build-hapix-from-source) and add it to your PATH. HapiX keeps the `hapi` command. If your Hub is already running, use its [Devices page](./installation.md#install-a-runner-from-the-hub) to add a Runner and skip the Hub startup step.

## Start the hub

```bash
hapi hub --no-relay
```

On first run, HapiX prints an access token and saves it to `~/.hapi/settings.json`. Open the local Hub at `http://127.0.0.1:3006` in a browser.

For access from another device, see [Hub setup](./installation.md#hub-setup).

## Start a coding session

```bash
hapi
```

Choose an installed agent from the picker. Its session appears in connected web and native clients.
To start one directly, use `hapi claude`, `hapi codex`, or another
[supported agent command](./agents.md). Scripts must specify the agent explicitly.

## Open the UI

Open your HapiX Hub address. Enter your access token if prompted. After that first sign-in you can add a passkey in Settings and use it instead of the token ([Authentication](./authentication.md)).

</Steps>

## Next steps

- [Seamless Handoff](./how-it-works.md#seamless-handoff) - Switch between terminal and phone seamlessly
- [Hub setup](./installation.md#hub-setup) - Access HapiX from anywhere
- [Notifications](./notifications.md) - Native app, Web Push, Telegram and ServerChan notifications
- [Deployment](./deployment.md) - Run HapiX as a persistent background service
- [Native apps](./native-apps.md) - Build, pair and use the iOS / Android clients
- [Install the PWA](./pwa.md) - Add the web app to your home screen
