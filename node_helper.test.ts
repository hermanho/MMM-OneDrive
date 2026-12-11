import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OneDriveMediaItem } from "./types/type";

const commonJsMocks = await vi.hoisted(async () => {
  const { mockCommonJsModule } = await import("./tests/mockCommonJsModule");
  const mockGetImageFromAlbum: any = vi.fn();
  const mockRefreshItem: any = vi.fn();
  const mockCreateIntervalRunner: any = vi.fn(() => ({
    skipToNext: vi.fn(),
    stop: vi.fn(),
    resume: vi.fn(),
  }));
  const mockUrlToDisk: any = vi.fn(() => Promise.resolve(2048));

  const nodeHelper = {
    create(classDefinition: object) {
      return function NodeHelperMock() {
        return classDefinition;
      };
    },
  };
  await mockCommonJsModule("node_helper", nodeHelper);
  await mockCommonJsModule("logger", {
    info: vi.fn(),
  });
  await mockCommonJsModule("./lib/OneDrivePhotos.js", {
    OneDrivePhotos: vi.fn(function () {
      return {
        on: vi.fn(),
        getAlbums: vi.fn(() => Promise.resolve([])),
        getAlbumThumbnail: vi.fn(() => Promise.resolve("mock-thumbnail-url")),
        getImageFromAlbum: mockGetImageFromAlbum,
        refreshItem: mockRefreshItem,
      };
    }),
  });
  await mockCommonJsModule("./lib/lib", {
    createDirIfNotExists: vi.fn(),
    createIntervalRunner: mockCreateIntervalRunner,
    internetStatusListener: { on: vi.fn() },
    urlToDisk: mockUrlToDisk,
  });

  return {
    mockGetImageFromAlbum,
    mockRefreshItem,
    mockCreateIntervalRunner,
    mockUrlToDisk,
  };
});

import nodeHelperObj from "./node_helper.js";

const { mockGetImageFromAlbum, mockRefreshItem, mockCreateIntervalRunner, mockUrlToDisk } = commonJsMocks;

const createMockPhoto = (overrides: Partial<OneDriveMediaItem> = {}): OneDriveMediaItem => ({
  id: "photo-1",
  baseUrl: "https://example.com/photo.jpg",
  baseUrlExpireDateTime: new Date(Date.now() + 60_000).toISOString(),
  mimeType: "image/jpeg",
  mediaMetadata: {
    dateTimeOriginal: "2024-01-01T00:00:00.000Z",
    manualExtractEXIF: null,
    width: "1920",
    height: "1080",
    photo: {},
  },
  parentReference: {
    driveId: "drive-1",
    driveType: "personal",
    id: "parent-1",
    name: "Pictures",
    path: "/drive/root:/Pictures",
  },
  filename: "photo.jpg",
  _albumId: "album-1",
  _albumTitle: "Album 1",
  _indexOfPhotos: 0,
  ...overrides,
});

describe("node_helper.js", () => {
  let helper: InstanceType<typeof nodeHelperObj>;
  let renderNext: () => Promise<void>;

  beforeEach(async () => {
    mockGetImageFromAlbum.mockReset();
    mockRefreshItem.mockReset();
    mockCreateIntervalRunner.mockClear();
    mockUrlToDisk.mockClear();

    helper = new nodeHelperObj();
    helper.name = "MMM-OneDrive";
    helper.path = process.cwd();
    helper.uiRunner = null;
    helper.cleanUpTimer = { push: vi.fn() } as any;
    helper.sendSocketNotification = vi.fn();
    helper.readFileSafe = vi.fn(() => Promise.resolve(""));
    helper.writeFileSafe = vi.fn(() => Promise.resolve());
    helper.saveCacheConfig = vi.fn(() => Promise.resolve());
    helper.tryToIntitialize = vi.fn(() => Promise.resolve());

    const config = {
      albums: [],
      updateInterval: 60_000,
      sort: "new",
      condition: {},
      showWidth: 1080,
      showHeight: 1920,
      timeFormat: "YYYY/MM/DD HH:mm",
      autoInfoPosition: false,
    };

    await helper.initializeAfterLoading(config as any);
    renderNext = mockCreateIntervalRunner.mock.calls[0][0];
    helper.selectedAlbums = [{ id: "album-1", name: "Album 1" } as any];
    vi.clearAllMocks();
  });

  afterEach(() => {
    helper?.stop();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("getImageList sorts newest first and resets photoRefreshPointer when out of range", async () => {
    mockGetImageFromAlbum.mockImplementation((albumId: string, validator?: (item: OneDriveMediaItem) => boolean) => {
      const items = [
        createMockPhoto({ id: `${albumId}-old`, mediaMetadata: { dateTimeOriginal: "2024-01-01T00:00:00.000Z", width: "1920", height: "1080", photo: {}, manualExtractEXIF: null } as any }),
        createMockPhoto({ id: `${albumId}-new`, mediaMetadata: { dateTimeOriginal: "2024-02-01T00:00:00.000Z", width: "1920", height: "1080", photo: {}, manualExtractEXIF: null } as any }),
      ];
      return Promise.resolve(typeof validator === "function" ? items.filter(validator) : items);
    });

    helper.selectedAlbums = [
      { id: "album-1", name: "Album 1" },
      { id: "album-2", name: "Album 2" },
    ] as any;
    helper.photoRefreshPointer = 99;

    await helper.getImageList();

    expect(helper.localPhotoList).toHaveLength(4);
    expect(helper.localPhotoList.map((photo) => photo._indexOfPhotos)).toEqual([0, 1, 2, 3]);
    expect(helper.localPhotoList[0].id).toContain("new");
    expect(helper.photoRefreshPointer).toBe(0);
  });

  it("getImageList applies configured filters and excludes videos", async () => {
    helper.config.condition = {
      minWidth: 1000,
      minHeight: 700,
    };

    mockGetImageFromAlbum.mockImplementation((_albumId: string, validator?: (item: OneDriveMediaItem) => boolean) => {
      const items = [
        createMockPhoto({ id: "valid-1" }),
        createMockPhoto({ id: "too-small", mediaMetadata: { dateTimeOriginal: "2024-01-01T00:00:00.000Z", width: "800", height: "600", photo: {}, manualExtractEXIF: null } as any }),
        createMockPhoto({ id: "video-1", mimeType: "video/mp4" }),
      ];
      return Promise.resolve(typeof validator === "function" ? items.filter(validator) : items);
    });

    await helper.getImageList();

    expect(helper.localPhotoList).toHaveLength(1);
    expect(helper.localPhotoList[0].id).toBe("valid-1");
  });

  it("prepareShowPhoto sends RENDER_PHOTO with the cached module URL", async () => {
    const photo = createMockPhoto({ filename: "My Photo.JPG" });

    const result = await helper.prepareShowPhoto(photo);

    expect(result).toBe(true);
    expect(mockUrlToDisk.mock.calls[0][0]).toEqual(expect.objectContaining({ id: "photo-1" }));
    const cacheFilename = mockUrlToDisk.mock.calls[0][1].split("/").at(-1);
    expect(cacheFilename).toMatch(/^[a-f0-9]{64}-cache\.jpg$/);
    expect(helper.cleanUpTimer?.push).toHaveBeenCalledWith(cacheFilename);
    expect(helper.sendSocketNotification).toHaveBeenCalledWith("RENDER_PHOTO", expect.objectContaining({
      url: `modules/MMM-OneDrive/cache/photos/${cacheFilename}`,
      album: expect.objectContaining({ id: "album-1" }),
    }));
  });

  it("finishes the random round across scans and avoids a repeat at the next round boundary", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    helper.config.sort = "random";
    const first = createMockPhoto({ id: "first" });
    const second = createMockPhoto({ id: "second" });
    const third = createMockPhoto({ id: "third" });
    const removed = createMockPhoto({ id: "removed" });
    mockGetImageFromAlbum.mockResolvedValue([first, second, removed]);
    await helper.getImageList();

    const download = Promise.withResolvers<number>();
    mockUrlToDisk.mockReturnValueOnce(download.promise);
    const firstRender = renderNext();
    mockGetImageFromAlbum.mockResolvedValue([{ ...first }, third, { ...second }, { ...third }]);
    await helper.getImageList();
    download.resolve(2048);
    await firstRender;
    await renderNext();
    await renderNext();

    expect(mockUrlToDisk.mock.calls.map(([photo]) => photo.id)).toEqual(["first", "third", "second"]);
    expect(helper.localPhotoList).toHaveLength(3);

    mockGetImageFromAlbum.mockResolvedValue([second, first, third]);
    await helper.getImageList();
    await renderNext();
    expect(mockUrlToDisk.mock.calls[3][0].id).toBe("third");
  });

  it("keeps the repeat rate at zero within rounds and distributes photos across positions", async () => {
    let seed = 0x4f6e6544;
    vi.spyOn(Math, "random").mockImplementation(() => {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed / 0x100000000;
    });
    helper.config.sort = "random";
    const photoCount = 6;
    const roundCount = 600;
    const photos = Array.from({ length: photoCount }, (_, index) => createMockPhoto({ id: String(index) }));
    mockGetImageFromAlbum.mockImplementation(() => Promise.resolve(photos.map((photo) => ({ ...photo }))));
    await helper.getImageList();

    for (let round = 0; round < roundCount; round++) {
      for (let position = 0; position < photoCount; position++) {
        if (position === photoCount / 2) await helper.getImageList();
        await renderNext();
      }
    }

    const played = mockUrlToDisk.mock.calls.map(([photo]) => Number(photo.id));
    expect(played).toHaveLength(roundCount * photoCount);
    const positionCounts = photos.map(() => Array<number>(photoCount).fill(0));
    let withinRoundRepeats = 0;
    let consecutiveRepeats = 0;
    for (let start = 0; start < played.length; start += photoCount) {
      const round = played.slice(start, start + photoCount);
      withinRoundRepeats += round.length - new Set(round).size;
      if (round[0] === played[start - 1]) consecutiveRepeats++;
      round.forEach((photo, position) => positionCounts[photo][position]++);
    }
    expect(withinRoundRepeats).toBe(0);
    expect(consecutiveRepeats).toBe(0);

    // Expect 100 appearances per photo per position, with room for sampling variation.
    for (const count of positionCounts.flat()) {
      expect(count).toBeGreaterThanOrEqual(65);
      expect(count).toBeLessThanOrEqual(135);
    }
  });

  it("renders same-name files from different drives with distinct cache URLs", async () => {
    const first = createMockPhoto();
    const second = createMockPhoto({ parentReference: { ...first.parentReference, driveId: "drive-2" } });
    mockGetImageFromAlbum.mockResolvedValue([first, second]);
    await helper.getImageList();
    await renderNext();
    await renderNext();

    const downloads = mockUrlToDisk.mock.calls;
    expect(downloads.map(([photo]) => photo.parentReference.driveId).sort()).toEqual(["drive-1", "drive-2"]);
    expect(downloads[0][1]).not.toBe(downloads[1][1]);
    const urls = vi.mocked(helper.sendSocketNotification).mock.calls
      .filter(([event]) => event === "RENDER_PHOTO")
      .map(([, payload]) => payload.url);
    expect(urls).toHaveLength(2);
    expect(new Set(urls).size).toBe(2);
  });

  it("prepareShowPhoto refreshes expired URLs before rendering", async () => {
    mockRefreshItem.mockResolvedValue({
      baseUrl: "https://example.com/refreshed.jpg",
      baseUrlExpireDateTime: new Date(Date.now() + 120_000).toISOString(),
    });

    const photo = createMockPhoto({
      id: "photo-expired",
      filename: "expired.jpg",
      baseUrl: "https://example.com/expired.jpg",
      baseUrlExpireDateTime: new Date(Date.now() - 60_000).toISOString(),
    });

    const result = await helper.prepareShowPhoto(photo);

    expect(result).toBe(true);
    expect(mockRefreshItem).toHaveBeenCalledWith(photo);
    expect(photo.baseUrl).toBe("https://example.com/refreshed.jpg");
  });
});
