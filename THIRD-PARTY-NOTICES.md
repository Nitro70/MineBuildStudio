# Third-party notices

MineBuild Studio includes the following software. Its licence text is also shipped inside the app
(`wwwroot/vendor/three-LICENSE.txt`).

## three.js r170

https://github.com/mrdoob/three.js, MIT License, Copyright (c) 2010-2024 three.js authors.
Used for the 3D view. `src/MineBuildStudio/wwwroot/vendor/three.module.min.js` is the unmodified
build from the r170 release.

## Microsoft Edge WebView2 SDK and .NET

The app is built on .NET 10 (MIT) and the Microsoft.Web.WebView2 NuGet package (BSD-style licence,
see https://www.nuget.org/packages/Microsoft.Web.WebView2). The self-contained exe bundles the .NET
runtime and the WebView2 loader.

## Minecraft

No Minecraft files are part of this project or its releases. On first start the app reads block
states, models, textures, names and tags from the user's own Minecraft client jar into a local cache.
Minecraft is a trademark of Mojang AB; this project is not affiliated with Mojang or Microsoft.
