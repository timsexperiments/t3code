import { beforeEach, expect, it, vi } from "vite-plus/test";

const network = vi.hoisted(() => ({ fetch: vi.fn<typeof fetch>() }));
vi.mock("../features/connection/proxyAuthNetwork", () => ({
  proxyAuthenticatedStreamFetch: network.fetch,
}));

import { downloadRemoteFile } from "./downloadRemoteFile";

beforeEach(() => network.fetch.mockReset());

it("streams an authenticated response into the file without collecting the body in memory", async () => {
  const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4])];
  const response = new Response(
    new ReadableStream({
      start(controller) {
        chunks.forEach((chunk) => controller.enqueue(chunk));
        controller.close();
      },
    }),
  );
  const buffer = vi.spyOn(response, "arrayBuffer");
  network.fetch.mockResolvedValue(response);
  const written: Uint8Array[] = [];
  const destination = {
    create: vi.fn(),
    writableStream: () =>
      new WritableStream<Uint8Array>({
        write: (chunk) => {
          written.push(chunk);
        },
      }),
  };
  const signal = new AbortController().signal;
  await downloadRemoteFile("https://environment.example/asset", destination, { signal });
  expect(written).toEqual(chunks);
  expect(buffer).not.toHaveBeenCalled();
  expect(network.fetch).toHaveBeenCalledWith("https://environment.example/asset", {
    credentials: "include",
    signal,
  });
});

it("does not create a file for a failed response and releases the response body", async () => {
  const cancel = vi.fn();
  network.fetch.mockResolvedValue(new Response(new ReadableStream({ cancel }), { status: 403 }));
  const destination = { create: vi.fn(), writableStream: () => new WritableStream<Uint8Array>() };
  await expect(
    downloadRemoteFile("https://environment.example/asset", destination, {
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("Could not download the file");
  expect(destination.create).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("cancels the response when the destination cannot be created", async () => {
  const cancel = vi.fn();
  network.fetch.mockResolvedValue(new Response(new ReadableStream({ cancel })));
  const destination = {
    create: () => {
      throw new Error("Storage unavailable");
    },
    writableStream: () => new WritableStream<Uint8Array>(),
  };
  await expect(
    downloadRemoteFile("https://environment.example/asset", destination, {
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("Storage unavailable");
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("does not cache an HTTP 200 gateway sign-in page as an image", async () => {
  const cancel = vi.fn();
  network.fetch.mockResolvedValue(
    new Response(new ReadableStream({ cancel }), {
      headers: { "content-type": "text/html; charset=utf-8" },
    }),
  );
  const destination = { create: vi.fn(), writableStream: () => new WritableStream<Uint8Array>() };
  await expect(
    downloadRemoteFile("https://environment.example/asset", destination, {
      signal: new AbortController().signal,
      expectedMediaType: "image",
    }),
  ).rejects.toThrow("Could not download the file");
  expect(destination.create).not.toHaveBeenCalled();
  expect(cancel).toHaveBeenCalledTimes(1);
});
