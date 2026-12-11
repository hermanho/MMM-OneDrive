"use strict";

/**
 * @typedef {import("./types/type").OneDriveMediaItem} OneDriveMediaItem
 */

const fs = require("node:fs");
const { writeFile, readFile, mkdir } = require("node:fs/promises");
const path = require("node:path");
const dayjs = require("dayjs");
const { Readable } = require("node:stream");
const { finished } = require("node:stream/promises");
const { RE2 } = require("re2-wasm");
const NodeHelper = require("node_helper");
const Log = require("logger");
const crypto = require("node:crypto");
const os = require("node:os");
const { OneDrivePhotos } = require("./lib/OneDrivePhotos.js");
const { shuffle } = require("./shuffle.js");
const { error_to_string } = require("./error_to_string.js");
const { createDirIfNotExists, createIntervalRunner, internetStatusListener } = require("./lib/lib");
const { urlToDisk } = require("./lib/lib");
const { DiskCaching } = require("./lib/DiskCaching");
const { getCompleteMemoryInfo } = require("./memory");

// const ONE_DAY = 24 * 60 * 60 * 1000; // 1 day in milliseconds
// const TWO_DAYS = 2 * ONE_DAY; // 2 days in milliseconds
const DEFAULT_SCAN_INTERVAL = 1000 * 60 * 55;
const MINIMUM_SCAN_INTERVAL = 1000 * 60 * 10;


/**
 * @type {OneDrivePhotos}
 */
let oneDrivePhotosInstance = null;

/** @param {OneDriveMediaItem} photo */
function photoKey(photo) {
  return JSON.stringify([photo.parentReference?.driveId ?? "", photo.id]);
}

const nodeHelperObject = {
  /** @type {OneDriveMediaItem[]} */
  localPhotoList: [],
  /** @type {number} */
  localPhotoPntr: 0,
  uiRunner: null,
  moduleSuspended: false,
  /** @type {DiskCaching} */
  cleanUpTimer: null,
  start: function () {
    this.log_info("Starting module helper");
    this.config = {};
    this.scanTimer = null;
    /** @type {microsoftgraph.DriveItem} */
    this.selectedAlbums = [];
    this.localPhotoList = [];
    this.photoRefreshPointer = 0;
    this.queue = null;
    this.initializeTimer = null;

    this.CACHE_ALBUMNS_PATH = path.resolve(this.path, "cache", "selectedAlbumsCache.json");
    this.CACHE_PHOTOLIST_PATH = path.resolve(this.path, "cache", "photoListCache.json");
    this.CACHE_CONFIG = path.resolve(this.path, "cache", "config.json");

    createDirIfNotExists(this.photoCacheDirPath());
    this.cleanUpTimer = new DiskCaching(this.photoCacheDirPath());
    this.cleanUpTimer.removeAll();

    this.log_info("Started");
  },

  socketNotificationReceived: function (notification, payload) {
    this.log_debug("notification received", notification);
    switch (notification) {
      case "INIT":
        this.initializeAfterLoading(payload);
        break;
      case "IMAGE_LOADED":
        {
          this.log_info("Image loaded:");
          this.log_info(JSON.stringify(payload));
        }
        break;
      case "MODULE_SUSPENDED":
        this.log_info("Module suspended");
        this.moduleSuspended = true;
        this.uiRunner?.stop();
        break;
      case "MODULE_RESUMED":
        this.log_info("Module resumed");
        this.moduleSuspended = false;
        this.uiRunner?.resume();
        break;
      case "NEXT_PHOTO":
        if (!this.moduleSuspended) {
          this.uiRunner?.skipToNext();
        }
        break;
      default:
        this.log_error("Unknown notification received", notification);
    }
  },

  log_debug: function (...args) {
    Log.debug(`[${this.name}] [node_helper]`, ...args);
  },

  log_info: function (...args) {
    Log.info(`[${this.name}] [node_helper]`, ...args);
  },

  log_error: function (...args) {
    Log.error(`[${this.name}] [node_helper]`, ...args);
  },

  log_warn: function (...args) {
    Log.warn(`[${this.name}] [node_helper]`, ...args);
  },

  tokenPath: function () {
    return path.join(this.path, "msal/token.json");
  },

  photoCacheDirPath: function () {
    return path.join(this.path, "cache", "photos");
  },

  initializeAfterLoading: async function (config) {
    this.config = config;
    this.debug = config.debug ? config.debug : false;
    this.log_info(`Debug mode ${this.debug}`);
    if (!this.config.scanInterval) {
      this.config.scanInterval = DEFAULT_SCAN_INTERVAL;
    }
    if (this.config.scanInterval < MINIMUM_SCAN_INTERVAL) {
      this.config.scanInterval = MINIMUM_SCAN_INTERVAL;
    }
    oneDrivePhotosInstance = new OneDrivePhotos({
      debug: this.debug,
      config: config,
      authTokenCachePath: this.tokenPath(),
    });
    oneDrivePhotosInstance.on("errorMessage", (message) => {
      this.log_info("Stop UI runner");
      this.uiRunner?.stop();
      this.sendSocketNotification("ERROR", message);
    });
    oneDrivePhotosInstance.on("authSuccess", () => {
      this.log_info("Resume UI runner");
      if (!this.moduleSuspended) {
        this.uiRunner?.resume();
      } else {
        this.log_info("Module is suspended, skipping resume");
      }
    });

    this.albumsFilters = [];
    for (const album of config.albums) {
      if (album.hasOwnProperty("source") && album.hasOwnProperty("flags")) {
        this.albumsFilters.push(new RE2(album.source, album.flags + "u"));
      } else {
        this.albumsFilters.push(album);
      }
    }

    this.startUIRenderClock();
    await this.tryToIntitialize();
  },

  tryToIntitialize: async function () {
    //set timer, in case if fails to retry in 2 min
    clearTimeout(this.initializeTimer);
    this.initializeTimer = setTimeout(
      () => {
        this.tryToIntitialize();
      },
      2 * 60 * 1000,
    );

    this.log_info("Starting Initialization");
    const cacheResult = await this.loadCache();

    if (cacheResult) {
      this.log_info("Show photos from cache for fast startup");
      this.uiRunner?.skipToNext();
    }

    this.log_info("Initialization complete!");
    clearTimeout(this.initializeTimer);
    this.log_info("Start first scanning.");
    this.startScanning();
  },

  calculateConfigHash: async function () {
    const tokenStr = await this.readFileSafe(this.tokenPath(), "MSAL Token");
    if (!tokenStr) {
      return undefined;
    }
    const hash = crypto.createHash("sha256").update(JSON.stringify(this.config) + "\n" + tokenStr)
      .digest("hex");
    return hash;
  },

  /**
   * Loads the cache if it exists and is not expired.
   * If the cache is expired or does not exist, it will skip loading and return false.
   * @returns {Promise<boolean>} true if cache was loaded successfully, false otherwise
   */
  loadCache: async function () {
    const cacheHash = await this.readCacheConfig("CACHE_HASH");
    const configHash = await this.calculateConfigHash();
    if (!cacheHash || cacheHash !== configHash) {
      this.log_info("Config or token has changed. Ignore cache");
      this.log_debug("hash: ", { cacheHash, configHash });
      this.sendSocketNotification("UPDATE_STATUS", "Loading from OneDrive...");
      return false;
    }
    this.log_info("Loading cache data");
    this.sendSocketNotification("UPDATE_STATUS", "Loading from cache");

    //load cached album list - if available
    this.log_info("Loading cached albumns list");
    try {
      const data = await readFile(this.CACHE_ALBUMNS_PATH, "utf-8");
      this.selectedAlbums = JSON.parse(data.toString());
      this.log_debug("successfully loaded selectedAlbums");
    } catch (err) {
      this.log_error("unable to load selectedAlbums cache", err);
    }
    if (!Array.isArray(this.selectedAlbums) || this.selectedAlbums.length === 0) {
      this.log_warn("No valid albums found. Skipping photo loading.");
      this.sendSocketNotification("UPDATE_STATUS", "");
      return false;
    }

    //load cached list - if available
    this.log_info("Loading cached list");
    try {
      const data = await readFile(this.CACHE_PHOTOLIST_PATH, "utf-8");
      const cachedPhotoList = JSON.parse(data.toString());
      // check if the cached photo list is empty
      if (Array.isArray(cachedPhotoList) && cachedPhotoList.length > 0) {
        this.setPhotoList(cachedPhotoList);
        this.log_info("successfully loaded photo list cache of ", this.localPhotoList.length, " photos");
        this.sendSocketNotification("UPDATE_STATUS", "");
        return true;
      }
    } catch (err) {
      this.log_error("unable to load photo list cache", err);
    }
    this.sendSocketNotification("UPDATE_STATUS", "");
    return false;
  },

  /** @returns {Promise<microsoftgraph.DriveItem[]>} album */
  getAlbums: async function () {
    try {
      const r = await oneDrivePhotosInstance.getAlbums();
      return r;
    } catch (err) {
      this.log_error(error_to_string(err));
    }
  },

  /** @param {OneDriveMediaItem[]} photos */
  setPhotoList: function (photos) {
    const uniquePhotos = new Map();
    for (const photo of photos) {
      const key = photoKey(photo);
      if (!uniquePhotos.has(key)) {
        uniquePhotos.set(key, photo);
      }
    }
    this.localPhotoList = [...uniquePhotos.values()];
    if (this.config.sort === "random") shuffle(this.localPhotoList);
    this.localPhotoList.forEach((photo, index) => {
      photo._indexOfPhotos = index;
    });
  },

  nextRandomPhoto: function () {
    const nextPhoto = this.localPhotoList.find((photo) => !this.attemptedRandomPhotoKeys.has(photoKey(photo)));
    if (nextPhoto) return nextPhoto;

    this.attemptedRandomPhotoKeys.clear();
    const photos = shuffle(this.localPhotoList);
    if (photos.length > 1 && photoKey(photos[0]) === this.lastRandomPhotoKey) {
      const swapIndex = 1 + Math.floor(Math.random() * (photos.length - 1));
      [photos[0], photos[swapIndex]] = [photos[swapIndex], photos[0]];
    }
    photos.forEach((photo, index) => {
      photo._indexOfPhotos = index;
    });
    return photos[0];
  },

  startUIRenderClock: function () {
    if (this.uiRunner) {
      this.log_info("UI render clock is already running. Skipped to re-create.");
      this.uiRunner.skipToNext();
      return;
    }
    this.log_info("Starting UI render clock");

    this.uiPhotoIndex = 0;
    this.attemptedRandomPhotoKeys = new Set();
    this.lastRandomPhotoKey = undefined;

    this.uiRunner = createIntervalRunner(async () => {
      if (this.moduleSuspended) {
        this.log_warn("Module suspended and skipping UI render. The uiRunner should not be running, but something went wrong.");
        return;
      }
      if (!this.localPhotoList || this.localPhotoList.length === 0) {
        this.log_warn("Not ready to render UI. No photos in list.");
        return;
      }

      let ret;
      if (this.config.sort === "random") {
        const photo = this.nextRandomPhoto();
        const key = photoKey(photo);
        // The list can be refreshed while the image is being downloaded.
        this.attemptedRandomPhotoKeys.add(key);
        ret = await this.prepareShowPhoto(photo);
        if (ret) this.lastRandomPhotoKey = key;
      } else {
        if (this.uiPhotoIndex >= this.localPhotoList.length) this.uiPhotoIndex = 0;
        ret = await this.prepareShowPhoto(this.localPhotoList[this.uiPhotoIndex]);
        this.uiPhotoIndex++;
        if (this.uiPhotoIndex >= this.localPhotoList.length) this.uiPhotoIndex = 0;
      }

      if (!ret) {
        setTimeout(() => {
          this.log_warn("Trigger to next cycle");
          this.uiRunner.skipToNext();
        }, 3000);
      }

    }, this.config.updateInterval);
  },

  startScanning: function () {
    if (this.scanTimer) {
      this.log_info("Scan album and photo now");
      this.scanTimer.skipToNext();
      return;
    }

    this.scanTimer = createIntervalRunner(async () => {
      const nextScanDt = new Date(Date.now() + this.config.scanInterval);
      const hasPhotos = this.localPhotoList.length > 0;
      await this.scanJob();
      this.log_info("Next scan will be at", nextScanDt.toLocaleString());

      if (this.uiRunner && (this.config.sort !== "random" || (!hasPhotos && this.localPhotoList.length > 0))) {
        this.uiRunner.skipToNext();
      }

    }, this.config.scanInterval);
    internetStatusListener.on("online", () => {
      this.log_info("Internet is back. Trigger scan job.");
      this.scanTimer?.skipToNext();
    });
  },

  scanJob: async function () {
    this.queue = null;
    const startDt = Date.now();
    this.log_info("Run scanJob");
    this.sendSocketNotification("UPDATE_STATUS", "Refreshing cache from OneDrive...");
    try {
      await this.getAlbumList();
      if (this.selectedAlbums.length > 0) {
        await this.getImageList();
        this.savePhotoListCache();

        // fire and forgot
        this.calculateConfigHash().then(async (hash) => {
          if (hash) {
            await this.saveCacheConfig("CACHE_HASH", hash);
          }
        });

        return true;
      } else {
        this.log_warn("There is no album to get photos.");
        return false;
      }
    } catch (err) {
      this.log_error(error_to_string(err));
    } finally {
      this.log_info("Run scanJob done, duration:", Date.now() - startDt);
      this.sendSocketNotification("UPDATE_STATUS", "");
    }
  },

  getAlbumList: async function () {
    this.log_info("Getting album list");
    /**
     * @type {microsoftgraph.DriveItem[]} 
     */
    const albums = await this.getAlbums();
    if (!albums || albums.length === 0) {
      this.log_warn("No albums found in your OneDrive. Re-use the old album list.");
      return;
    }
    /** 
     * @type {microsoftgraph.DriveItem[]} 
     */
    const selectedAlbums = [];
    for (const ta of this.albumsFilters) {
      const matches = albums.filter((a) => {
        if (ta instanceof RE2) {
          this.log_debug(`RE2 match ${ta.source} -> '${a.name}' : ${ta.test(a.name)}`);
          return ta.test(a.name);
        } else {
          return ta === a.name;
        }
      });
      if (matches.length === 0) {
        this.log_warn(`Can't find "${ta instanceof RE2
          ? ta.source
          : ta}" in your album list.`);
      } else {
        for (const match of matches) {
          if (!selectedAlbums.some(a => a.id === match.id)) {
            selectedAlbums.push(match);
          }
        }
      }
    }
    this.log_info("Finish Album scanning. Properly scanned :", selectedAlbums.length);
    this.log_info("Albums:", selectedAlbums.map((a) => a.name).join(", "));

    this.writeFileSafe(this.CACHE_ALBUMNS_PATH, JSON.stringify(selectedAlbums, null, 4), "Album list cache");

    for (const a of selectedAlbums) {
      const url = await oneDrivePhotosInstance.getAlbumThumbnail(a);
      if (url) {
        const fpath = path.join(this.path, "cache", a.id);
        const file = fs.createWriteStream(fpath);
        const response = await fetch(url);
        await finished(Readable.fromWeb(response.body).pipe(file));
      }
    }
    this.selectedAlbums = selectedAlbums;
    this.log_info("getAlbumList done");
  },

  getImageList: async function () {
    this.log_info("Getting image list");
    const condition = this.config.condition;
    /**
     * @param {OneDriveMediaItem} photo
     */
    const photoCondition = (photo) => {
      if (!photo.hasOwnProperty("mediaMetadata")) return false;
      const data = photo.mediaMetadata;
      if (photo.mimeType.startsWith("video/")) return false;
      const ct = dayjs(data.dateTimeOriginal);
      if (condition.fromDate && dayjs(condition.fromDate).isAfter(ct)) return false;
      if (condition.toDate && dayjs(condition.toDate).isBefore(ct)) return false;
      if (condition.minWidth && Number(condition.minWidth) > Number(data.width)) return false;
      if (condition.minHeight && Number(condition.minHeight) > Number(data.height)) return false;
      if (condition.maxWidth && Number(condition.maxWidth) < Number(data.width)) return false;
      if (condition.maxHeight && Number(condition.maxHeight) < Number(data.height)) return false;
      const whr = Number(data.width) / Number(data.height);
      if (condition.minWHRatio && Number(condition.minWHRatio) > whr) return false;
      if (condition.maxWHRatio && Number(condition.maxWHRatio) < whr) return false;
      return true;
    };
    /** @type {OneDriveMediaItem[]} */
    const photos = [];
    try {
      for (const album of this.selectedAlbums) {
        this.log_info(`Prepare to get photo list from '${album.name}'`);
        const list = await oneDrivePhotosInstance.getImageFromAlbum(album.id, photoCondition);
        list.forEach((i) => {
          i._albumTitle = album.name;
        });
        this.log_info(`Got ${list.length} photo(s) from '${album.name}'`);
        photos.push(...list);
      }
      if (photos.length > 0) {
        if (this.config.sort === "new" || this.config.sort === "old") {
          photos.sort((a, b) => {
            const at = dayjs(a.mediaMetadata.dateTimeOriginal);
            const bt = dayjs(b.mediaMetadata.dateTimeOriginal);
            if (at.isBefore(bt) && this.config.sort === "new") return 1;
            if (at.isAfter(bt) && this.config.sort === "old") return 1;
            return -1;
          });
        }
        this.setPhotoList(photos);
        this.log_info(`Total indexed photos: ${this.localPhotoList.length}`);
        if (this.photoRefreshPointer >= this.localPhotoList.length) {
          this.photoRefreshPointer = 0;
        }
      } else {
        this.log_warn("photos.length is 0");
      }
    } catch (err) {
      this.log_error(error_to_string(err));
      throw err;
    }
  },

  /** @param {OneDriveMediaItem} photo */
  prepareShowPhoto: async function (photo) {
    const album = this.selectedAlbums.find((a) => a.id === photo._albumId);

    this.log_info("Loading to UI:", { id: photo.id, filename: photo.filename, album: album?.name });

    if (photo?.baseUrlExpireDateTime) {
      const expireDt = new Date(photo.baseUrlExpireDateTime);
      if (!isNaN(+expireDt) && expireDt.getTime() < Date.now()) {
        this.log_info(`Image ${photo.filename} url expired ${photo.baseUrlExpireDateTime}, refreshing...`);
        const p = await oneDrivePhotosInstance.refreshItem(photo);
        if (!p) {
          this.log_error(`Failed to refresh image ${photo.filename}`);
          return false;
        }

        photo.baseUrl = p.baseUrl;
        photo.baseUrlExpireDateTime = p.baseUrlExpireDateTime;
        this.log_info(`Image ${photo.filename} url refreshed new baseUrlExpireDateTime: ${photo.baseUrlExpireDateTime}`);
      }
    }

    const cacheFilename = crypto.createHash("sha256").update(photoKey(photo)).digest("hex") + "-cache.jpg";

    const photoLocalPath = path.join(this.photoCacheDirPath(), cacheFilename);

    try {
      // const fileSize = await urlToDisk(photo, photoLocalPath, { width: this.config.showWidth * 2, height: this.config.showHeight * 2 });
      const fileSize = await urlToDisk(photo, photoLocalPath);
      const fileSizeInKB = (fileSize / 1024).toFixed(2);

      const url = `modules/${this.name}/cache/photos/${encodeURIComponent(cacheFilename)}`;
      this.cleanUpTimer.push(cacheFilename);
      const payload = { photo, album, url };
      this.log_info("Image send to UI:");
      this.log_info(JSON.stringify({ id: photo.id, filename: photo.filename, index: photo._indexOfPhotos, fileSizeInKB }));
      this.sendSocketNotification("RENDER_PHOTO", payload);

      if (this.debug) {
        this.logMemoryUsage();
      }

      return true;
    } catch (err) {
      const errorMessages = [`Image loading fails: ${photo.id}, ${photo.filename}, ${photo.baseUrl}`];
      if (err?.name === "FetchHTTPError") {
        // silently skip the error
        return false;
      }
      if (err) {
        errorMessages.push(` > ${err?.name}, ${err?.message}, ${err?.name}`);
        errorMessages.push(err?.stack || err);
      }
      this.log_error(errorMessages.join("\n"));
    }
    return false;
  },

  stop: function () {
    this.log_info("Stopping module helper");
    clearInterval(this.scanTimer);
    this.uiRunner?.stop();
  },

  savePhotoListCache: function () {
    (async () => {
      await this.writeFileSafe(this.CACHE_PHOTOLIST_PATH, JSON.stringify(this.localPhotoList, null, 4), "Photo list cache");
    })();
  },

  readFileSafe: async function (filePath, fileDescription) {
    if (!fs.existsSync(filePath)) {
      this.log_warn(`${fileDescription} does not exist: ${filePath}`);
      return null;
    }
    try {
      const data = await readFile(filePath, "utf-8");
      return data.toString();
    } catch (err) {
      this.log_error(`unable to read ${fileDescription}: ${filePath}`);
      this.log_error(error_to_string(err));
    }
    return null;
  },

  writeFileSafe: async function (filePath, data, fileDescription) {
    try {
      const dirname = path.dirname(filePath);
      if (!fs.existsSync(dirname)) {
        await mkdir(dirname, { recursive: true });
      }
      await writeFile(filePath, data);
      this.log_debug(fileDescription + " saved");
    } catch (err) {
      this.log_error(`unable to write ${fileDescription}: ${filePath}`);
      this.log_error(error_to_string(err));
    }
  },

  readCacheConfig: async function (key) {
    try {
      let config = {};
      if (fs.existsSync(this.CACHE_CONFIG)) {
        const configStr = await this.readFileSafe(this.CACHE_CONFIG, "Cache Config");
        config = JSON.parse(configStr || null);
      }
      if (Object(config).hasOwnProperty(key)) {
        return config[key];
      } else {
        return undefined;
      }
    } catch (err) {
      this.log_error("unable to read Cache Config");
      this.log_error(error_to_string(err));
    }
  },

  saveCacheConfig: async function (key, value) {
    try {
      let config = {};
      // What if the config file is crashed?
      try {
        if (fs.existsSync(this.CACHE_CONFIG)) {
          const configStr = await this.readFileSafe(this.CACHE_CONFIG, "Cache config JSON");
          config = JSON.parse(configStr || null) || {};
        }
      } catch (err) {
        this.log_error("unable to read Cache Config");
        this.log_error(error_to_string(err));
      }
      config[key] = value;
      await this.writeFileSafe(this.CACHE_CONFIG, JSON.stringify(config, null, 4), "Cache config JSON");
      this.log_debug(`Cache config ${key} saved`);
    } catch (err) {
      this.log_error("unable to write Cache Config");
      this.log_error(error_to_string(err));
    }
  },

  logMemoryUsage: function () {
    const memInfo = getCompleteMemoryInfo();

    const messages = [
      `- RAM:      total: ${memInfo.ram.total} MB; free: ${memInfo.ram.free} MB; used: ${memInfo.ram.used} MB`,
      `- SWAP:     total: ${memInfo.swap.total} MB; free: ${memInfo.swap.free} MB; used: ${memInfo.swap.used} MB; cached: ${memInfo.swap.cached} MB`,
      `- GPU:     allocated: ${memInfo.gpu.allocated} MB; reloc: ${memInfo.gpu.reloc} MB (used: ~${memInfo.gpu.used} MB; free: ~${memInfo.gpu.free} MB)`,
      `- OTHERS:   uptime: ${Math.floor(os.uptime() / 60)} minutes; timeZone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
    ].join("\n");
    this.log_info(messages);
  },
};

module.exports = NodeHelper.create(nodeHelperObject);
