declare module 'shapefile' {
  export interface ShpSource {
    read(): Promise<{ done: boolean; value?: any }>;
  }
  export function open(
    shp: ArrayBuffer | Uint8Array | Buffer,
    dbf?: ArrayBuffer | Uint8Array | Buffer | null,
    options?: { encoding?: string }
  ): Promise<ShpSource>;
}
