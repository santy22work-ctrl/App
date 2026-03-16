import express from "express";
import { createServer as createViteServer } from "vite";
import Database from "better-sqlite3";
import path from "path";
import { fileURLToPath } from "url";

console.log("Starting server.ts execution...");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const db = new Database("harvest.db");

// Initialize database
db.exec(`
  CREATE TABLE IF NOT EXISTS blocks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    variety TEXT,
    pms TEXT,
    asc_code TEXT,
    estimated_tons REAL NOT NULL,
    target_bin_weight REAL NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS harvest_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    block_id INTEGER NOT NULL,
    container_type TEXT DEFAULT 'bin',
    container_count INTEGER NOT NULL,
    weight_kg REAL NOT NULL,
    docket_number INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (block_id) REFERENCES blocks (id)
  );

  CREATE TABLE IF NOT EXISTS truck_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    max_weight_tons REAL DEFAULT 25,
    max_bins_total INTEGER DEFAULT 60,
    max_pallets_total INTEGER DEFAULT 40,
    truck_count INTEGER DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS trucks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    max_weight_tons REAL NOT NULL,
    max_bins_total INTEGER NOT NULL,
    max_pallets_total INTEGER NOT NULL,
    is_active INTEGER DEFAULT 1,
    truck_max_bins INTEGER DEFAULT 0,
    truck_max_pallets INTEGER DEFAULT 0,
    trailer_max_bins INTEGER DEFAULT 0,
    trailer_max_pallets INTEGER DEFAULT 0,
    truck_max_weight_tons REAL DEFAULT 0,
    trailer_max_weight_tons REAL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS container_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    bin_weight_kg REAL DEFAULT 40,
    pallet_weight_kg REAL DEFAULT 25,
    crate_weight_kg REAL DEFAULT 2
  );

  CREATE TABLE IF NOT EXISTS docket_sequence (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    next_number INTEGER DEFAULT 1001
  );

  INSERT OR IGNORE INTO docket_sequence (id, next_number) VALUES (1, 1001);

  INSERT OR IGNORE INTO truck_config (id, max_weight_tons, max_bins_total, max_pallets_total, truck_count) 
  VALUES (1, 25, 60, 40, 1);

  INSERT OR IGNORE INTO container_config (id, bin_weight_kg, pallet_weight_kg, crate_weight_kg) 
  VALUES (1, 40, 25, 2);
`);

// Migration: Handle legacy 'bins' column and ensure schema matches current requirements
const tableInfo = db.pragma("table_info(harvest_entries)") as any[];
const hasBins = tableInfo.some(col => col.name === 'bins');

if (hasBins) {
  try {
    // 1. Create a temporary table with the new schema
    db.exec(`
      CREATE TABLE harvest_entries_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        block_id INTEGER NOT NULL,
        container_type TEXT DEFAULT 'bin',
        container_count INTEGER NOT NULL,
        weight_kg REAL NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (block_id) REFERENCES blocks (id)
      )
    `);

    // 2. Copy data from the old table to the new one
    // We map 'bins' to 'container_count' if it's not already set
    db.exec(`
      INSERT INTO harvest_entries_new (id, block_id, container_type, container_count, weight_kg, created_at)
      SELECT id, block_id, 
             COALESCE(container_type, 'bin'), 
             COALESCE(container_count, bins, 0), 
             weight_kg, created_at
      FROM harvest_entries
    `);

    // 3. Drop the old table
    db.exec("DROP TABLE harvest_entries");

    // 4. Rename the new table to the original name
    db.exec("ALTER TABLE harvest_entries_new RENAME TO harvest_entries");
    
    console.log("Successfully migrated harvest_entries table and removed 'bins' column.");
  } catch (e) {
    console.error("Migration failed:", e);
  }
}

// Ensure other columns exist (for cases where table was created without them but without 'bins' either)
try {
  db.exec("ALTER TABLE harvest_entries ADD COLUMN container_type TEXT DEFAULT 'bin'");
} catch (e) {}
try {
  db.exec("ALTER TABLE harvest_entries ADD COLUMN container_count INTEGER DEFAULT 0");
} catch (e) {}

// Migration: Add pms and asc_code columns if they don't exist
try {
  db.exec("ALTER TABLE blocks ADD COLUMN variety TEXT");
} catch (e) {}
try {
  db.exec("ALTER TABLE blocks ADD COLUMN pms TEXT");
} catch (e) {}
try {
  db.exec("ALTER TABLE blocks ADD COLUMN asc_code TEXT");
} catch (e) {}

// Migration: Add color column if it doesn't exist
try {
  db.exec("ALTER TABLE blocks ADD COLUMN color TEXT DEFAULT '#141414'");
} catch (e) {}

// Migration: Add truck_count column if it doesn't exist
try {
  db.exec("ALTER TABLE truck_config ADD COLUMN truck_count INTEGER DEFAULT 1");
} catch (e) {}

// Migration: Add tare and net weight columns to harvest_entries
try {
  db.exec("ALTER TABLE harvest_entries ADD COLUMN tare_weight_kg REAL DEFAULT 0");
} catch (e) {}
try {
  db.exec("ALTER TABLE harvest_entries ADD COLUMN net_weight_kg REAL DEFAULT 0");
} catch (e) {}
try {
  db.exec("ALTER TABLE harvest_entries ADD COLUMN docket_number INTEGER");
} catch (e) {}

// Populate docket_number for existing entries if they are null
try {
  const entriesWithoutDocket = db.prepare("SELECT id FROM harvest_entries WHERE docket_number IS NULL ORDER BY id ASC").all() as any[];
  if (entriesWithoutDocket.length > 0) {
    const lastDocket = (db.prepare("SELECT MAX(docket_number) as last FROM harvest_entries").get() as any).last || 0;
    const update = db.prepare("UPDATE harvest_entries SET docket_number = ? WHERE id = ?");
    db.transaction(() => {
      entriesWithoutDocket.forEach((entry, index) => {
        update.run(lastDocket + index + 1, entry.id);
      });
    })();
  }
} catch (e) {
  console.error("Failed to populate docket numbers:", e);
}

// Set net_weight_kg to weight_kg for older entries that don't have it calculated
try {
  db.exec("UPDATE harvest_entries SET net_weight_kg = weight_kg WHERE net_weight_kg = 0 AND weight_kg > 0");
} catch (e) {}

// Migration: Move truck_config to trucks table
try {
  db.exec("ALTER TABLE trucks ADD COLUMN is_active INTEGER DEFAULT 1");
} catch (e) {}

try {
  db.exec("ALTER TABLE trucks ADD COLUMN truck_max_bins INTEGER DEFAULT 0");
} catch (e) {}
try {
  db.exec("ALTER TABLE trucks ADD COLUMN truck_max_pallets INTEGER DEFAULT 0");
} catch (e) {}
try {
  db.exec("ALTER TABLE trucks ADD COLUMN trailer_max_bins INTEGER DEFAULT 0");
} catch (e) {}
try {
  db.exec("ALTER TABLE trucks ADD COLUMN trailer_max_pallets INTEGER DEFAULT 0");
} catch (e) {}
try {
  db.exec("ALTER TABLE trucks ADD COLUMN truck_max_weight_tons REAL DEFAULT 0");
} catch (e) {}
try {
  db.exec("ALTER TABLE trucks ADD COLUMN trailer_max_weight_tons REAL DEFAULT 0");
} catch (e) {}

try {
  const truckCount = (db.prepare("SELECT COUNT(*) as count FROM trucks").get() as any).count;
  if (truckCount === 0) {
    const oldConfig = db.prepare("SELECT * FROM truck_config WHERE id = 1").get() as any;
    if (oldConfig) {
      const count = oldConfig.truck_count || 1;
      for (let i = 0; i < count; i++) {
        db.prepare(
          "INSERT INTO trucks (name, max_weight_tons, max_bins_total, max_pallets_total, is_active) VALUES (?, ?, ?, ?, 1)"
        ).run(`Truck ${i + 1}`, oldConfig.max_weight_tons, oldConfig.max_bins_total, oldConfig.max_pallets_total);
      }
    } else {
      db.prepare(
        "INSERT INTO trucks (name, max_weight_tons, max_bins_total, max_pallets_total, is_active) VALUES (?, ?, ?, ?, 1)"
      ).run("Truck 1", 25, 60, 40);
    }
  }
} catch (e) {}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API Routes
  app.get("/api/blocks", (req, res) => {
    const blocks = db.prepare("SELECT * FROM blocks ORDER BY created_at DESC").all();
    res.json(blocks);
  });

  app.post("/api/blocks", (req, res) => {
    const { name, variety, color, pms, asc_code, estimated_tons, target_bin_weight } = req.body;
    const info = db.prepare(
      "INSERT INTO blocks (name, variety, color, pms, asc_code, estimated_tons, target_bin_weight) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(name, variety || '', color || '#141414', pms || '', asc_code || '', estimated_tons, target_bin_weight);
    res.json({ id: info.lastInsertRowid });
  });

  app.get("/api/entries", (req, res) => {
    const entries = db.prepare(`
      SELECT e.*, b.name as block_name 
      FROM harvest_entries e 
      JOIN blocks b ON e.block_id = b.id 
      ORDER BY e.created_at DESC
    `).all();
    res.json(entries);
  });

  app.post("/api/entries", (req, res) => {
    const { block_id, container_type, container_count, weight_kg, tare_weight_kg, net_weight_kg } = req.body;
    
    const lastDocket = (db.prepare("SELECT MAX(docket_number) as last FROM harvest_entries").get() as any).last || 0;
    const nextDocket = lastDocket + 1;

    const info = db.prepare(
      "INSERT INTO harvest_entries (block_id, container_type, container_count, weight_kg, tare_weight_kg, net_weight_kg, docket_number) VALUES (?, ?, ?, ?, ?, ?, ?)"
    ).run(block_id, container_type || 'bin', container_count, weight_kg, tare_weight_kg || 0, net_weight_kg || weight_kg, nextDocket);
    res.json({ id: info.lastInsertRowid, docket_number: nextDocket });
  });

  app.get("/api/blocks/:id/entries", (req, res) => {
    const { id } = req.params;
    const entries = db.prepare("SELECT * FROM harvest_entries WHERE block_id = ? ORDER BY created_at DESC").all(id);
    res.json(entries);
  });

  app.put("/api/entries/:id", (req, res) => {
    const { id } = req.params;
    const { container_count, weight_kg, tare_weight_kg, net_weight_kg } = req.body;
    db.prepare(
      "UPDATE harvest_entries SET container_count = ?, weight_kg = ?, tare_weight_kg = ?, net_weight_kg = ? WHERE id = ?"
    ).run(container_count, weight_kg, tare_weight_kg, net_weight_kg, id);
    res.json({ success: true });
  });

  app.delete("/api/entries/:id", (req, res) => {
    const { id } = req.params;
    db.prepare("DELETE FROM harvest_entries WHERE id = ?").run(id);
    res.json({ success: true });
  });

  app.get("/api/truck-config", (req, res) => {
    const config = db.prepare("SELECT * FROM truck_config WHERE id = 1").get();
    res.json(config);
  });

  app.post("/api/truck-config", (req, res) => {
    const { max_weight_tons, max_bins_total, max_pallets_total, truck_count } = req.body;
    db.prepare(`
      UPDATE truck_config 
      SET max_weight_tons = ?, max_bins_total = ?, max_pallets_total = ?, truck_count = ?
      WHERE id = 1
    `).run(max_weight_tons, max_bins_total, max_pallets_total, truck_count || 1);
    res.json({ success: true });
  });

  app.get("/api/trucks", (req, res) => {
    const trucks = db.prepare("SELECT * FROM trucks ORDER BY id ASC").all();
    res.json(trucks);
  });

  app.post("/api/trucks", (req, res) => {
    const { name, max_weight_tons, max_bins_total, max_pallets_total, is_active, truck_max_bins, truck_max_pallets, trailer_max_bins, trailer_max_pallets, truck_max_weight_tons, trailer_max_weight_tons } = req.body;
    const info = db.prepare(
      "INSERT INTO trucks (name, max_weight_tons, max_bins_total, max_pallets_total, is_active, truck_max_bins, truck_max_pallets, trailer_max_bins, trailer_max_pallets, truck_max_weight_tons, trailer_max_weight_tons) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    ).run(name, max_weight_tons, max_bins_total, max_pallets_total, is_active === undefined ? 1 : is_active, truck_max_bins || 0, truck_max_pallets || 0, trailer_max_bins || 0, trailer_max_pallets || 0, truck_max_weight_tons || 0, trailer_max_weight_tons || 0);
    res.json({ id: info.lastInsertRowid });
  });

  app.put("/api/trucks/sync", (req, res) => {
    try {
      const trucks = req.body;
      if (!Array.isArray(trucks)) {
        return res.status(400).json({ error: "Invalid payload: expected an array" });
      }
      
      db.transaction(() => {
        const existingIds = trucks
          .filter((t: any) => t.id && t.id !== 0)
          .map((t: any) => Number(t.id));
          
        if (existingIds.length > 0) {
          db.prepare(`DELETE FROM trucks WHERE id NOT IN (${existingIds.join(',')})`).run();
        } else {
          db.prepare("DELETE FROM trucks").run();
        }
        
        const update = db.prepare("UPDATE trucks SET name = ?, max_weight_tons = ?, max_bins_total = ?, max_pallets_total = ?, is_active = ?, truck_max_bins = ?, truck_max_pallets = ?, trailer_max_bins = ?, trailer_max_pallets = ?, truck_max_weight_tons = ?, trailer_max_weight_tons = ? WHERE id = ?");
        const insert = db.prepare("INSERT INTO trucks (name, max_weight_tons, max_bins_total, max_pallets_total, is_active, truck_max_bins, truck_max_pallets, trailer_max_bins, trailer_max_pallets, truck_max_weight_tons, trailer_max_weight_tons) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        
        for (const truck of trucks) {
          const isActive = truck.is_active === undefined ? 1 : truck.is_active;
          const truckMaxWeight = Number(truck.truck_max_weight_tons) || 0;
          const trailerMaxWeight = Number(truck.trailer_max_weight_tons) || 0;
          const maxWeight = truckMaxWeight + trailerMaxWeight;
          const truckMaxBins = Number(truck.truck_max_bins) || 0;
          const truckMaxPallets = Number(truck.truck_max_pallets) || 0;
          const trailerMaxBins = Number(truck.trailer_max_bins) || 0;
          const trailerMaxPallets = Number(truck.trailer_max_pallets) || 0;
          
          const maxBins = truckMaxBins + trailerMaxBins;
          const maxPallets = truckMaxPallets + trailerMaxPallets;
          
          if (truck.id) {
            const result = update.run(truck.name || 'Unnamed Truck', maxWeight, maxBins, maxPallets, isActive, truckMaxBins, truckMaxPallets, trailerMaxBins, trailerMaxPallets, truckMaxWeight, trailerMaxWeight, Number(truck.id));
            if (result.changes === 0) {
              insert.run(truck.name || 'Unnamed Truck', maxWeight, maxBins, maxPallets, isActive, truckMaxBins, truckMaxPallets, trailerMaxBins, trailerMaxPallets, truckMaxWeight, trailerMaxWeight);
            }
          } else {
            insert.run(truck.name || 'Unnamed Truck', maxWeight, maxBins, maxPallets, isActive, truckMaxBins, truckMaxPallets, trailerMaxBins, trailerMaxPallets, truckMaxWeight, trailerMaxWeight);
          }
        }
      })();
      res.json({ success: true });
    } catch (error) {
      console.error("Sync error:", error);
      res.status(500).json({ error: String(error) });
    }
  });

  app.put("/api/trucks/:id", (req, res) => {
    const { id } = req.params;
    const { name, is_active, truck_max_bins, truck_max_pallets, trailer_max_bins, trailer_max_pallets, truck_max_weight_tons, trailer_max_weight_tons } = req.body;
    
    const max_weight_tons = (Number(truck_max_weight_tons) || 0) + (Number(trailer_max_weight_tons) || 0);
    const max_bins_total = (Number(truck_max_bins) || 0) + (Number(trailer_max_bins) || 0);
    const max_pallets_total = (Number(truck_max_pallets) || 0) + (Number(trailer_max_pallets) || 0);

    db.prepare(
      "UPDATE trucks SET name = ?, max_weight_tons = ?, max_bins_total = ?, max_pallets_total = ?, is_active = ?, truck_max_bins = ?, truck_max_pallets = ?, trailer_max_bins = ?, trailer_max_pallets = ?, truck_max_weight_tons = ?, trailer_max_weight_tons = ? WHERE id = ?"
    ).run(name, max_weight_tons, max_bins_total, max_pallets_total, is_active, truck_max_bins || 0, truck_max_pallets || 0, trailer_max_bins || 0, trailer_max_pallets || 0, truck_max_weight_tons || 0, trailer_max_weight_tons || 0, id);
    res.json({ success: true });
  });

  app.delete("/api/trucks/:id", (req, res) => {
    const { id } = req.params;
    db.prepare("DELETE FROM trucks WHERE id = ?").run(id);
    res.json({ success: true });
  });

  app.get("/api/container-config", (req, res) => {
    const config = db.prepare("SELECT * FROM container_config WHERE id = 1").get();
    res.json(config);
  });

  app.post("/api/container-config", (req, res) => {
    const { bin_weight_kg, pallet_weight_kg } = req.body;
    db.prepare(`
      UPDATE container_config 
      SET bin_weight_kg = ?, pallet_weight_kg = ? 
      WHERE id = 1
    `).run(bin_weight_kg, pallet_weight_kg);
    res.json({ success: true });
  });

  app.get("/api/report", (req, res) => {
    const report = db.prepare(`
      SELECT 
        b.id,
        b.name,
        b.variety,
        b.color,
        b.pms,
        b.asc_code,
        b.estimated_tons,
        b.target_bin_weight,
        COALESCE(SUM(CASE WHEN e.container_type = 'bin' THEN e.container_count ELSE 0 END), 0) as total_bins,
        COALESCE(SUM(CASE WHEN e.container_type = 'pallet' THEN e.container_count ELSE 0 END), 0) as total_pallets,
        COALESCE(SUM(e.weight_kg), 0) as total_kg,
        COALESCE(SUM(e.net_weight_kg), 0) as total_net_kg,
        COALESCE(SUM(e.tare_weight_kg), 0) as total_tare_kg
      FROM blocks b
      LEFT JOIN harvest_entries e ON b.id = e.block_id
      GROUP BY b.id
    `).all();
    res.json(report);
  });

  app.delete("/api/blocks/:id", (req, res) => {
    const { id } = req.params;
    const deleteEntries = db.prepare("DELETE FROM harvest_entries WHERE block_id = ?");
    const deleteBlock = db.prepare("DELETE FROM blocks WHERE id = ?");
    
    const transaction = db.transaction(() => {
      deleteEntries.run(id);
      deleteBlock.run(id);
    });
    
    transaction();
    res.json({ success: true });
  });

  app.put("/api/blocks/:id", (req, res) => {
    const { id } = req.params;
    const { name, variety, color, pms, asc_code, estimated_tons, target_bin_weight } = req.body;
    db.prepare(
      "UPDATE blocks SET name = ?, variety = ?, color = ?, pms = ?, asc_code = ?, estimated_tons = ?, target_bin_weight = ? WHERE id = ?"
    ).run(name, variety || '', color, pms || '', asc_code || '', estimated_tons, target_bin_weight, id);
    res.json({ success: true });
  });

  app.get("/api/docket-number", (req, res) => {
    const sequence = db.prepare("SELECT next_number FROM docket_sequence WHERE id = 1").get() as any;
    res.json({ docket_number: sequence.next_number });
  });

  app.post("/api/docket-number/increment", (req, res) => {
    db.prepare("UPDATE docket_sequence SET next_number = next_number + 1 WHERE id = 1").run();
    const sequence = db.prepare("SELECT next_number FROM docket_sequence WHERE id = 1").get() as any;
    res.json({ docket_number: sequence.next_number });
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server is listening on 0.0.0.0:${PORT}`);
    console.log(`NODE_ENV: ${process.env.NODE_ENV}`);
  });
}

startServer().catch(err => {
  console.error("Failed to start server:", err);
});
