# MMM-OneDrive Change Log

**`[1.10.0] - 2026/12/11`**
- Fixed: random slideshows now show each eligible photo once per round and preserve progress across album scans
- Fixed: prevent the same photo from appearing at the boundary between random rounds
- Fixed: deduplicate indexed photos and use unique cache paths for photos with matching names or IDs from different drives
- Build(deps): update dependencies

**`[1.9.5] - 2026/11/13`**
- Fixed: prevent concurrent OneDrive authentication attempts from starting multiple device-code sign-ins
- Fixed: skip redundant retries when silent authentication requires user interaction
- Feat: log short SHA-256 fingerprints of cached refresh tokens to help diagnose token-cache updates without exposing token values

**`[1.9.4] - 2026/11/06`**
- Feat: migrate the build pipeline from Rollup to Rolldown
- Feat: migrate linting from ESLint to Oxlint
- Build(deps): update dependencies, including MSAL Node, Babel, Oxlint, and Vitest
- Chore: use the project Node.js version file in CI workflows

**`[1.9.3] - 2026/10/15`**
- Build(deps): dependency update (#47)

**`[1.8.1] - 2025/11/10`**
- Fixed: photo loading animation effect
- Feat: remove progressive jpg when convert from heic for better image quality
- Build(deps): dependencies update

**`[1.8.0] - 2025/11/09`**
- Feat: replace backgroundImage css with img tag for improved reliability and memory management
- Feat: add memory cleanup logic in render to prevent memory leaks
- Feat: add isOnline function to check internet status
- Feat: add DiskCaching class to manage cached files with periodic cleanup
- Feat: reduce css animation when GPU is disabled
- Feat: save jpg image to disk instead of base64 in socketio to reduce memory usage
- Fixed: reduce caching file size
- Fixed: msal directory is not existed
- Docs: add MEMORY_SWAP.md with memory and swap configuration guidance for Raspberry Pi
- Docs: move INSTALL.md to docs/ directory
- Build(deps): dependencies update

**`[1.6.0] - 2025/08/25`**
- Feat: Refactored `OneDrivePhotos` to TypeScript for improved maintainability.
- Feat: Replaced Jimp with Sharp for faster and more reliable image processing.
- Feat: Improved error handling and retry logic for network and authentication failures.
- Fixed: Filtered out video files by MIME type.
- Fixed: Issues with photo display, scan timing, and error handling in rendering.
- Fixed: Various bug fixes and code cleanups.

**`[1.5.4] - 2025/08/08`**
- Fixed: UI render timer re-create when front end is refreshed #28

**`[1.5.3] - 2025/07/09`**
- Fixed: module suspend (MMM-ModuleScheduler) not working

**`[1.5.2] - 2025/07/09`**
- Feat: change page size to 1000 in getChildrenInAlbum request
- Fixed: memory leaked in convertHEIC
- Fixed: electron will be crashed (V8 OOM error) when message is too big or non string type in frontend

**`[1.5.1] - 2025/07/03`**
- Fixed: batchRequestRefresh and refreshItem did not work correctly

**`[1.5.0] - 2025/07/01`**
- Feat: scanInterval parameter in config to control how often to check OneDrive for new or updated photos

**`[1.4.2] - 2025/06/21`**
- Fixed: disable this.getEXIF due to perf issue, global variable momentjs inject problem, ignore non image file when check EXIF #20
- Fixed: photo flickering on change
- Fixed: application hang after processed many HEIC photos

**`[1.4.1] - 2025/06/11`**
- Fixed: image failed loading due to URL expired #16

**`[1.4.0] - 2025/06/09`**
- Fixed: HEIC image cannot be loaded #16
- Feat: Convert frontend code to typescript
- Build(deps): dependencies update:  
  - "exifreader": "^4.31.0",
  - "@rollup/plugin-commonjs": "^25.0.7",
  - "@rollup/plugin-node-resolve": "^15.2.3",
  - "@rollup/plugin-terser": "^0.4.4",
  - "@rollup/plugin-typescript": "^11.1.6",
  - "eslint": "^9.28.0",
  - "eslint-config-prettier": "^10.1.5",
  - "eslint-plugin-prettier": "^5.4.1",
  - "globals": "^15.13.0",
  - "prettier": "^3.2.4",
  - "rollup": "^4.41.2",
  - "rollup-plugin-banner2": "^1.3.1",
  - "typescript": "^5.3.3",
  - "typescript-eslint": "^8.33.1"
  - "@babel/runtime": "7.26.10"

**`[1.3.0] - 2024/12/04`**
- Fixed: no token auth flow when first time
- Feat:
  - add OAuth2.0 device code flow
  - add more logging
  - update document

**`[1.2.0] - 2024/12/04`**
- Fixed: The resource could not be found when getAlbumType #10
- Build(deps): dependencies update:
  - "@azure/msal-node": "^2.16.2"
  - "immutable": "^5.0.3"
  - "@eslint/eslintrc": "^3.2.0"
  - "@eslint/js": "^9.16.0"
  - "eslint": "^9.16.0"
  - "eslint-plugin-jsdoc": "^50.6.0"
  - "globals": "^15.13.0

**`[1.1.1] - 2024/10/09`**
- Fixed: wrap require("electron") inside the function for the headless environment

**`[1.1.0] - 2024/08/15`**
- Fixed: albumn info did not show when startup caching 
- Fixed: depedencies packages update
- Added: Allow regular expression ([RE2 engine](https://github.com/google/re2)) in album names
- Changed: Update README.md and INSTALL.md

**`[1.0.0] - 2023/07/17`**
First version
