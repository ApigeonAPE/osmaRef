# osmaRef
Your all-in-one referee client. ~~(yeah same as [wyReferee](https://github.com/wesley-221/wyReferee))~~

This client works on both stable ~~and lazer~~, so you don't need another IRC client anymore.

Windows builds are available from GitHub Releases. macOS builds can be made locally from source.

## Features

* Support both stable ~~and lazer~~ (lazer is currently not supported because of OAuth limits)
* Easy import tournaments from `bracket.json` and [Mayumi](https://mayumi.xyz)
* Unique "Win-by Rule" interpreter
* Discord webhook support
* Highly customizable message triggers
* Automatically check & sync scores from mplink
* lazer `!mp` commands compatibility (partly)

## How to use

1. Download `.exe (installer)` or `.zip (portable)` from [latest release](https://github.com/ApigeonAPE/osmaRef/releases/latest).
2. Run `.exe` and follow the install guidance, or unzip `.zip` to a directory like `D:\softwares\osmaRef`.
3. Run `osmaRef.exe`.
4. Login with your osu! account and IRC account.
5. Create or import a tournament.
6. Handle the refereeing.

## Build for macOS

On a Mac with Node.js 22.12 or newer, run these commands from the repository root:

```sh
npm ci
npm run dev          # Run the development build
npm run package:mac  # Build a .dmg for this Mac's architecture
```

The disk image is created in `apps/desktop/release/`. Open it and drag `osmaRef.app` into Applications. To select an architecture explicitly, run `npm run package:mac -- --arm64` for Apple Silicon or `npm run package:mac -- --x64` for Intel.

The local build uses ad-hoc signing. For public releases, use Developer ID signing and notarization. Update macOS builds by rebuilding and replacing the app. Settings and tournament data are stored in `~/Library/Application Support/osmaRef`.

## Special thanks

Helping with test: [natsume umi](https://osu.ppy.sh/users/17069002), [LinRa Tsukasa](https://osu.ppy.sh/users/30431253), [AkizukiKanna225](https://osu.ppy.sh/users/32739668), [COOLEST](https://osu.ppy.sh/users/37953028), [Cornet](https://osu.ppy.sh/users/18468376). <3 u guys

Mayumi linking support: [yaowan233](https://osu.ppy.sh/users/3162675)

Feature reference: [wyReferee](https://github.com/wesley-221/wyReferee)
