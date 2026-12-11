import { crc32, deflateRawSync } from 'node:zlib';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrinterModelWithPrinters, PrinterWithModel } from './domain/types';
import { createApp } from './app';
import type { Storage } from './storage';
import { openTestStorage } from './storage/testStorage';

const TOKEN = 'test-admin-token';
const admin = { Authorization: `Bearer ${TOKEN}` };

let db: Storage;
let stop: (() => Promise<void>) | undefined;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  ({ storage: db, stop } = await openTestStorage('printers'));
}, 120_000);

afterAll(async () => stop?.());

// A new app per test: wrong admin keys are rate limited per app.
beforeEach(() => {
  app = createApp({ db, adminToken: TOKEN });
});

const storedArchives = () => db.printerFiles.ids();

describe('printers warehouse', () => {
  const u1Model = { name: 'Snapmaker U1', manufacturer: 'Snapmaker', plate: { widthMm: 270, depthMm: 270, heightMm: 270 }, maxColors: 4 };
  const createModel = async (body: object = u1Model) =>
    (await request(app).post('/api/printer-models').set(admin).send(body).expect(201)).body as PrinterModelWithPrinters;
  const createPrinter = async (body: object) => (await request(app).post('/api/printers').set(admin).send(body).expect(201)).body as PrinterWithModel;
  const uploadProfiles = (id: string, data: Buffer, name = 'U1 profiles.zip') =>
    request(app).post(`/api/printer-models/${id}/profiles`).set(admin).set('Content-Type', 'application/octet-stream').set('X-File-Name', encodeURIComponent(name)).send(data);
  const presets = zipFile({
    'printer/Snapmaker U1 (0.4 nozzle).json': JSON.stringify({ type: 'machine', name: 'Snapmaker U1 (0.4 nozzle)', inherits: 'fdm_U1' }),
    'printer/fdm_U1.json': JSON.stringify({ type: 'machine', name: 'fdm_U1', instantiation: 'false' }),
    'process/0.20 Standard.json': JSON.stringify({ type: 'process', name: '0.20 Standard @Snapmaker U1 (0.4 nozzle)' }),
    'filament/Generic PLA.json': JSON.stringify({ type: 'filament', name: 'Generic PLA @U1 0.4 nozzle' }),
    'filament/': '',
    'readme.txt': 'Exported from OrcaSlicer',
    'broken.json': '{ not json',
  });

  beforeEach(async () => {
    for (const { id } of await db.printers.list()) await db.printers.delete(id);
    for (const { id } of await db.printerModels.list()) await db.printerModels.delete(id);
    for (const id of await storedArchives()) await db.printerFiles.delete(id);
  });

  it('is admin only', async () => {
    const model = await createModel();
    const printer = await createPrinter({ name: 'U1-01', modelId: model.id });
    for (const path of ['/api/printers', `/api/printers/${printer.id}`, '/api/printer-models', '/api/printer-models/templates', `/api/printer-models/${model.id}`, `/api/printer-models/${model.id}/profiles`]) {
      await request(app).get(path).expect(401);
    }
    await request(app).post('/api/printers').send({ name: 'x', modelId: model.id }).expect(401);
    await request(app).post('/api/printer-models').send(u1Model).expect(401);
    await request(app).put(`/api/printer-models/${model.id}`).send(u1Model).expect(401);
    await request(app).delete(`/api/printers/${printer.id}`).expect(401);
    await request(app).delete(`/api/printer-models/${model.id}`).expect(401);
    await request(app).post(`/api/printer-models/${model.id}/profiles`).set('Content-Type', 'application/octet-stream').send(presets).expect(401);
    expect(await db.printers.get(printer.id)).not.toBeNull();
    expect(await db.printerModels.get(model.id)).not.toBeNull();
  });

  it('adds, edits and deletes printer models with trimmed texts and unique names', async () => {
    const model = await createModel({ ...u1Model, name: ' Snapmaker U1 ', manufacturer: ' Snapmaker ', plate: { widthMm: 270.004, depthMm: 270, heightMm: 270 } });
    expect(model).toEqual({ id: expect.any(String), ...u1Model, profiles: null, printers: [], createdAt: expect.any(String), updatedAt: model.createdAt });
    await createModel({ ...u1Model, name: 'Bambu Lab A1 mini', manufacturer: undefined });
    expect((await request(app).get('/api/printer-models').set(admin).expect(200)).body.map((m: PrinterModelWithPrinters) => [m.name, m.manufacturer]))
      .toEqual([['Bambu Lab A1 mini', ''], ['Snapmaker U1', 'Snapmaker']]);
    const taken = await request(app).post('/api/printer-models').set(admin).send({ ...u1Model, name: 'snapmaker u1' }).expect(409);
    expect(taken.body.details).toEqual(['A printer model named "snapmaker u1" already exists. Model names must be unique.']);

    const { body: edited } = await request(app).put(`/api/printer-models/${model.id}`).set(admin).send({ ...u1Model, maxColors: 8 }).expect(200);
    expect(edited).toEqual({ ...model, maxColors: 8, updatedAt: expect.any(String) });
    expect((await request(app).get(`/api/printer-models/${model.id}`).set(admin).expect(200)).body).toEqual(edited);
    await request(app).put(`/api/printer-models/${model.id}`).set(admin).send({ ...u1Model, name: 'Bambu Lab A1 MINI' }).expect(409);
    await request(app).put('/api/printer-models/missing').set(admin).send(u1Model).expect(404);

    await request(app).delete(`/api/printer-models/${model.id}`).set(admin).expect(204);
    await request(app).delete(`/api/printer-models/${model.id}`).set(admin).expect(404);
    await request(app).get(`/api/printer-models/${model.id}`).set(admin).expect(404);
  });

  it('reports every problem of an invalid model at once', async () => {
    const { body } = await request(app).post('/api/printer-models').set(admin).send({
      name: ' ', manufacturer: 'x'.repeat(81), plate: { widthMm: 0, depthMm: 270, heightMm: 270 }, maxColors: 2.5,
    }).expect(400);
    expect(body.error).toBe('The printer model has problems.');
    expect(body.details).toEqual([
      'Enter the model name (up to 120 characters).',
      'The manufacturer can have at most 80 characters.',
      'Print plate width, depth and height must be between 1 and 5000 mm.',
      'Max colors must be a whole number from 1 to 64.',
    ]);
    await request(app).post('/api/printer-models').set(admin).send({ ...u1Model, maxColors: 0 }).expect(400);
    await request(app).post('/api/printer-models').set(admin).send({ ...u1Model, plate: { widthMm: 270, depthMm: 270 } }).expect(400);
    await request(app).post('/api/printer-models').set(admin).send({ ...u1Model, profiles: null }).expect(400);
  });

  it('offers known printers to start a model from', async () => {
    const { body: templates } = await request(app).get('/api/printer-models/templates').set(admin).expect(200);
    expect(templates).toContainEqual(u1Model);
    expect(templates.map((template: { name: string }) => template.name))
      .toEqual([...templates.map((template: { name: string }) => template.name)].sort((a, b) => a.localeCompare(b)));
    // Templates are not models of the warehouse.
    expect((await request(app).get('/api/printer-models').set(admin).expect(200)).body).toEqual([]);
  });

  it('adds, lists, edits and deletes printers of a model, which share its plate, colors and profiles', async () => {
    const u1 = await createModel();
    const a1 = await createModel({ ...u1Model, name: 'Bambu Lab A1 mini', plate: { widthMm: 180, depthMm: 180, heightMm: 180 } });
    const printer = await createPrinter({ name: '  U1-01 ', modelId: u1.id, location: ' Rack B ' });
    const { printers: _printers, ...u1Plain } = u1;
    expect(printer).toEqual({
      id: expect.any(String), name: 'U1-01', modelId: u1.id, location: 'Rack B', notes: '', model: u1Plain,
      queue: { length: 0, nextStart: expect.any(String) },
      createdAt: expect.any(String), updatedAt: printer.createdAt,
    });
    const second = await createPrinter({ name: 'U1-02', modelId: u1.id, notes: 'Spare' });
    expect((await request(app).get('/api/printer-models').set(admin)).body.find((m: PrinterModelWithPrinters) => m.id === u1.id).printers)
      .toEqual([{ id: printer.id, name: 'U1-01' }, { id: second.id, name: 'U1-02' }]);

    // A change to the model (and its profiles) shows on every printer of it.
    await request(app).put(`/api/printer-models/${u1.id}`).set(admin).send({ ...u1Model, plate: { widthMm: 271, depthMm: 271, heightMm: 260 }, maxColors: 8 }).expect(200);
    await uploadProfiles(u1.id, presets).expect(201);
    const { body: listed } = await request(app).get('/api/printers').set(admin).expect(200);
    expect(listed.map((p: PrinterWithModel) => [p.name, p.model?.plate.heightMm, p.model?.maxColors, p.model?.profiles?.fileName])).toEqual([
      ['U1-01', 260, 8, 'U1 profiles.zip'], ['U1-02', 260, 8, 'U1 profiles.zip'],
    ]);

    const taken = await request(app).post('/api/printers').set(admin).send({ name: 'u1-01', modelId: a1.id }).expect(409);
    expect(taken.body.details).toEqual(['A printer named "u1-01" already exists. Names must be unique.']);
    const { body: moved } = await request(app).put(`/api/printers/${second.id}`).set(admin).send({ name: 'A1-01', modelId: a1.id, location: 'Desk' }).expect(200);
    expect(moved).toEqual({
      ...second, name: 'A1-01', modelId: a1.id, location: 'Desk', notes: '', model: expect.objectContaining({ id: a1.id, maxColors: 4 }), queue: { length: 0, nextStart: expect.any(String) }, updatedAt: expect.any(String),
    });
    expect((await request(app).get(`/api/printers/${second.id}`).set(admin).expect(200)).body).toEqual({ ...moved, queue: { length: 0, nextStart: expect.any(String) } });

    // Plate size, colors and profiles can't be set on a printer.
    await request(app).put(`/api/printers/${second.id}`).set(admin).send({ name: 'A1-01', modelId: a1.id, maxColors: 2 }).expect(400);
    await request(app).post('/api/printers').set(admin).send({ name: 'X', modelId: a1.id, plate: u1Model.plate }).expect(400);
    await request(app).post(`/api/printers/${second.id}/profiles`).set(admin).set('Content-Type', 'application/octet-stream').send(presets).expect(404);

    await request(app).put('/api/printers/missing').set(admin).send({ name: 'X', modelId: a1.id }).expect(404);
    await request(app).delete(`/api/printers/${printer.id}`).set(admin).expect(204);
    await request(app).delete(`/api/printers/${printer.id}`).set(admin).expect(404);
    await request(app).get(`/api/printers/${printer.id}`).set(admin).expect(404);
  });

  it('requires an existing model for a printer and reports every problem at once', async () => {
    const { body } = await request(app).post('/api/printers').set(admin).send({ name: ' ', modelId: '', location: 'x'.repeat(201) }).expect(400);
    expect(body.error).toBe('The printer has problems.');
    expect(body.details).toEqual([
      'Enter a name for the printer (up to 80 characters).',
      'Choose the printer model.',
      'The location can have at most 200 characters.',
    ]);
    expect((await request(app).post('/api/printers').set(admin).send({ name: 'U1-01', modelId: 'missing' }).expect(400)).body.details)
      .toEqual(['The chosen printer model does not exist any more. Choose another one.']);
    await request(app).post('/api/printers').set(admin).send({ name: 'U1-01' }).expect(400);
  });

  it('refuses to delete a model that printers use', async () => {
    const model = await createModel();
    const a = await createPrinter({ name: 'U1-01', modelId: model.id });
    await createPrinter({ name: 'U1-02', modelId: model.id });
    const { body } = await request(app).delete(`/api/printer-models/${model.id}`).set(admin).expect(409);
    expect(body.error).toBe('"Snapmaker U1" is the model of U1-01, U1-02. Delete these printers or give them another model first.');
    await request(app).delete(`/api/printers/${a.id}`).set(admin).expect(204);
    await request(app).delete(`/api/printer-models/${model.id}`).set(admin).expect(409);
    expect(await db.printerModels.get(model.id)).not.toBeNull();
  });

  it('uploads, replaces, downloads and removes a model\'s profile archive, listing its presets', async () => {
    const model = await createModel();
    const { body: withProfiles } = await uploadProfiles(model.id, presets, 'Snapmaker U1 profiles.orca_printer').expect(201);
    expect(withProfiles.profiles).toEqual({
      fileId: expect.stringMatching(/^[0-9a-f]{24}$/), fileName: 'Snapmaker U1 profiles.orca_printer', sizeBytes: presets.length, uploadedAt: expect.any(String),
      entries: [
        { name: 'printer/Snapmaker U1 (0.4 nozzle).json', sizeBytes: expect.any(Number) },
        { name: 'printer/fdm_U1.json', sizeBytes: expect.any(Number) },
        { name: 'process/0.20 Standard.json', sizeBytes: expect.any(Number) },
        { name: 'filament/Generic PLA.json', sizeBytes: expect.any(Number) },
        { name: 'readme.txt', sizeBytes: 24 },
        { name: 'broken.json', sizeBytes: 10 },
      ],
      presets: {
        machine: ['Snapmaker U1 (0.4 nozzle)', 'fdm_U1'],
        process: ['0.20 Standard @Snapmaker U1 (0.4 nozzle)'],
        filament: ['Generic PLA @U1 0.4 nozzle'],
      },
    });
    expect((await request(app).get(`/api/printer-models/${model.id}`).set(admin).expect(200)).body).toEqual(withProfiles);

    const download = await request(app).get(`/api/printer-models/${model.id}/profiles`).set(admin).buffer(true).parse(binaryParser).expect(200);
    expect(download.headers['content-type']).toBe('application/zip');
    expect(download.headers['content-disposition']).toBe("attachment; filename*=UTF-8''Snapmaker%20U1%20profiles.orca_printer");
    expect(download.headers['cache-control']).toBe('private, no-store');
    expect(Buffer.compare(download.body, presets)).toBe(0);

    // Editing keeps the archive; a new upload replaces it and deletes the old file.
    const { body: edited } = await request(app).put(`/api/printer-models/${model.id}`).set(admin).send({ ...u1Model, maxColors: 2 }).expect(200);
    expect(edited.profiles).toEqual(withProfiles.profiles);
    const replacement = zipFile({ 'only.json': JSON.stringify({ type: 'filament', name: 'PETG' }) });
    const { body: replaced } = await uploadProfiles(model.id, replacement).expect(201);
    expect(replaced.profiles.fileName).toBe('U1 profiles.zip');
    expect(replaced.profiles.presets).toEqual({ machine: [], process: [], filament: ['PETG'] });
    expect(await storedArchives()).toEqual([replaced.profiles.fileId]);

    const { body: removed } = await request(app).delete(`/api/printer-models/${model.id}/profiles`).set(admin).expect(200);
    expect(removed.profiles).toBeNull();
    await request(app).delete(`/api/printer-models/${model.id}/profiles`).set(admin).expect(404);
    await request(app).get(`/api/printer-models/${model.id}/profiles`).set(admin).expect(404);
    expect(await storedArchives()).toEqual([]);

    // Deleting the model deletes its archive.
    await uploadProfiles(model.id, replacement).expect(201);
    await request(app).delete(`/api/printer-models/${model.id}`).set(admin).expect(204);
    expect(await storedArchives()).toEqual([]);
    await uploadProfiles('missing', replacement).expect(404);
  });

  it('rejects archives that are not ZIP files, empty archives and oversized uploads', async () => {
    const model = await createModel();
    for (const data of [Buffer.from('not a zip archive at all, just text'), Buffer.from('PK'), Buffer.concat([Buffer.from('PK\u0003\u0004'), Buffer.alloc(40)])]) {
      expect((await uploadProfiles(model.id, data).expect(400)).body.error).toContain('ZIP');
    }
    expect((await uploadProfiles(model.id, zipFile({ 'folder/': '' })).expect(400)).body.error).toBe('The ZIP archive contains no files.');
    await request(app).post(`/api/printer-models/${model.id}/profiles`).set(admin).send({ zip: true }).expect(400);
    await uploadProfiles(model.id, Buffer.alloc(20 * 1024 * 1024 + 1)).expect(413);
    expect((await request(app).get(`/api/printer-models/${model.id}`).set(admin)).body.profiles).toBeNull();
    expect(await storedArchives()).toEqual([]);
  });
});

/** Reads a binary response body into a Buffer (superagent has no parser for application/zip). */
function binaryParser(response: { on(event: string, listener: (chunk: Buffer) => void): unknown }, done: (err: Error | null, body: Buffer) => void) {
  const chunks: Buffer[] = [];
  response.on('data', (chunk: Buffer) => chunks.push(chunk));
  response.on('end', () => done(null, Buffer.concat(chunks)));
}

/** A ZIP archive with the given files (deflated, like real exports; names ending in "/" are folders). */
function zipFile(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(text, 'utf8');
    const deflated = data.length > 0 ? deflateRawSync(data) : Buffer.alloc(0);
    const method = data.length > 0 ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6); // UTF-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.concat([local, nameBytes, deflated]);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x800, 8);
    header.writeUInt16LE(method, 10);
    header.writeUInt32LE(crc32(data), 16);
    header.writeUInt32LE(deflated.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(nameBytes.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([header, nameBytes]));
    locals.push(entry);
    offset += entry.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
