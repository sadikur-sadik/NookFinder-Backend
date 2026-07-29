import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { MongoClient, ObjectId } from 'mongodb';
import dotenv from 'dotenv';

dotenv.config();

const PORT = process.env.PORT || 5000;
const MONGODB_URI = process.env.MONGODB_URI;

if (!MONGODB_URI) {
  console.error("MONGODB_URI environment variable is missing!");
  process.exit(1);
}

// 1. DATABASE CONNECTIVITY
const client = new MongoClient(MONGODB_URI);
export const db = client.db("nookfinder");

async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("Connected successfully to MongoDB Atlas database from Express root.");
  } catch (err) {
    console.error("Failed to connect to MongoDB Atlas:", err);
    throw err;
  }
}

async function disconnectFromMongoDB() {
  try {
    await client.close();
    console.log("MongoDB connection closed gracefully.");
  } catch (err) {
    console.error("Error closing MongoDB connection:", err);
  }
}

// 2. TYPES AND MIDDLEWARE
export interface UserSessionProfile {
  _id: ObjectId;
  name: string;
  email: string;
  image?: string;
  createdAt: Date;
  updatedAt: Date;
  userId: string;
  userName: string;
  userEmail: string;
}

export interface AuthRequest extends Request {
  user?: UserSessionProfile;
  sessionToken?: string;
}

const app = express();

// Enable CORS for frontend local server
const allowedOrigins = ['http://localhost:3000', 'http://127.0.0.1:3000'];
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (allowedOrigins.indexOf(origin) === -1) {
      const msg = 'The CORS policy for this site does not allow access from the specified Origin.';
      return callback(new Error(msg), false);
    }
    return callback(null, true);
  },
  credentials: true
}));

app.use(express.json());

// Hybrid Authentication Middleware
export async function authMiddleware(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    let token: string | null = null;

    // 1. Try to extract token from Authorization: Bearer <token> Header
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      token = authHeader.split(' ')[1];
    }

    // 2. If missing, fallback to parsing the Better-Auth session cookie
    if (!token && req.headers.cookie) {
      const cookies = Object.fromEntries(
        req.headers.cookie.split(';').map(c => {
          const parts = c.trim().split('=');
          return [parts[0], parts.slice(1).join('=')];
        })
      );
      token = cookies['better-auth.session_token'] || cookies['session_token'] || null;
    }

    if (!token) {
      console.warn("[Auth Middleware] Authorization token or cookie is missing.");
      return res.status(401).json({ error: "Authentication session is required." });
    }

    // 3. Query the native MongoDB 'session' collection
    const sessionDoc = await db.collection("session").findOne({ token: token });

    if (!sessionDoc) {
      console.warn("[Auth Middleware] Session token not found in database.");
      return res.status(401).json({ error: "Invalid session token." });
    }

    // 4. Verify if the session has expired
    const isExpired = new Date() > new Date(sessionDoc.expiresAt);
    if (isExpired) {
      console.warn("[Auth Middleware] Session token has expired.");
      return res.status(401).json({ error: "Session has expired. Please log in again." });
    }

    // 5. Query the 'user' collection using the sessionDoc.userId (supporting both string and ObjectId check)
    const userIdStr = sessionDoc.userId;
    let userIdObj: any = null;
    try {
      userIdObj = new ObjectId(sessionDoc.userId);
    } catch (_) {}

    const userDoc = await db.collection("user").findOne({
      $or: [
        { _id: userIdStr },
        { _id: userIdObj },
        { id: sessionDoc.userId }
      ]
    });

    if (!userDoc) {
      console.warn(`[Auth Middleware] User not found for ID: ${sessionDoc.userId}`);
      return res.status(401).json({ error: "Authenticated user profile not found." });
    }

    // 6. Attach the fully hydrated user document and token to the request
    req.user = {
      _id: userDoc._id,
      name: userDoc.name,
      email: userDoc.email,
      image: userDoc.image,
      createdAt: userDoc.createdAt,
      updatedAt: userDoc.updatedAt,
      userId: userDoc._id.toString(),
      userName: userDoc.name || 'Anonymous User',
      userEmail: userDoc.email || ''
    };
    req.sessionToken = token;

    console.log(`[Auth Middleware] User "${req.user.name}" authorized successfully.`);
    return next();

  } catch (error) {
    console.error("Critical failure in authMiddleware:", error);
    return res.status(500).json({ error: "Authentication server encountered an error." });
  }
}

// 3. ROUTE ENDPOINTS

// POST: Add a new Nook
app.post('/api/nooks', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const {
      name, type, address, noiseLevel, outletDensity, wifiSpeed,
      openingTime, closingTime, foodAvailable, vibe, description, imageUrl,
      timezone, fees
    } = req.body;

    if (!name || !type || !address || !noiseLevel || !outletDensity || !wifiSpeed || !openingTime || !closingTime || !description || !imageUrl) {
      return res.status(400).json({ error: "Missing required workspace parameters" });
    }

    if (!req.user) {
      return res.status(401).json({ error: "User session context missing" });
    }

    const nooksCollection = db.collection("nooks");
    const doc = {
      name,
      type,
      address,
      noiseLevel,
      outletDensity,
      wifiSpeed: Number(wifiSpeed),
      openingTime,
      closingTime,
      foodAvailable: Boolean(foodAvailable),
      vibe: vibe || "",
      description,
      imageUrl,
      timezone: timezone || "UTC",
      fees: fees || { type: "none" },
      userId: req.user.userId,
      userName: req.user.userName,
      userEmail: req.user.userEmail,
      createdAt: new Date().toISOString()
    };

    const result = await nooksCollection.insertOne(doc);
    return res.status(201).json({
      success: true,
      id: result.insertedId,
      message: "Workspace nooks mapped successfully"
    });

  } catch (error) {
    console.error("Error creating nook:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});

// GET: Public Search/Filtering/Sorting
app.get('/api/nooks', async (req: Request, res: Response) => {
  try {
    const { search, noiseLevel, outletDensity, sortBy, sortOrder } = req.query;

    const query: any = {};

    // Search query matching regex
    if (search && typeof search === "string") {
      const regex = new RegExp(search, "i");
      query.$or = [
        { name: regex },
        { address: regex },
        { vibe: regex }
      ];
    }

    if (noiseLevel && typeof noiseLevel === "string" && noiseLevel !== "all") {
      query.noiseLevel = noiseLevel;
    }

    if (outletDensity && typeof outletDensity === "string" && outletDensity !== "all") {
      query.outletDensity = outletDensity;
    }

    const sort: any = {};
    if (sortBy && typeof sortBy === "string" && sortBy !== "none") {
      const order = sortOrder === "desc" ? -1 : 1;
      sort[sortBy] = order;
    } else {
      sort.createdAt = -1;
    }

    const nooksCollection = db.collection("nooks");
    const nooks = await nooksCollection.find(query).sort(sort).toArray();

    return res.status(200).json({
      success: true,
      data: nooks
    });

  } catch (error) {
    console.error("Error querying nooks:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});

// GET: User-Owned Workspace Nooks
app.get('/api/nooks/user-owned', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    if (!req.user) {
      return res.status(401).json({ error: "User session context missing" });
    }

    const nooksCollection = db.collection("nooks");
    const userNooks = await nooksCollection.find({ userId: req.user.userId }).sort({ createdAt: -1 }).toArray();

    return res.status(200).json({
      success: true,
      data: userNooks
    });

  } catch (error) {
    console.error("Error loading user-owned nooks:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});

// GET: Retrieve a single workspace nook by ID
app.get('/api/nooks/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;

    // Strict 24-character hexadecimal regex validation
    const hex24Regex = /^[0-9a-fA-F]{24}$/;
    if (!id || !hex24Regex.test(id)) {
      return res.status(400).json({ error: "Invalid nook ID format" });
    }

    const nooksCollection = db.collection("nooks");
    const query: any = {
      $or: [
        { _id: id },               // Match raw string (for seed data)
        { _id: new ObjectId(id) }  // Match BSON ObjectId (for form-created data)
      ]
    };

    const nook = await nooksCollection.findOne(query);

    if (!nook) {
      return res.status(404).json({ error: "Nook workspace not found" });
    }

    return res.status(200).json(nook);
  } catch (error) {
    console.error("Error retrieving nook by ID:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});

// DELETE: Deletes an owned Nook document
app.delete('/api/nooks/:id', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ error: "Nook ID parameter is required" });
    }

    if (!req.user) {
      return res.status(401).json({ error: "User session context missing" });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid nook ID format" });
    }

    const nooksCollection = db.collection("nooks");
    const nook = await nooksCollection.findOne({ _id: new ObjectId(id) });

    if (!nook) {
      return res.status(404).json({ error: "Nook workspace not found" });
    }

    if (nook.userId !== req.user.userId) {
      return res.status(403).json({ error: "Forbidden: You do not own this nook listing" });
    }

    const result = await nooksCollection.deleteOne({ _id: new ObjectId(id) });
    if (result.deletedCount === 1) {
      return res.status(200).json({
        success: true,
        message: "Workspace nook deleted successfully from database"
      });
    } else {
      return res.status(500).json({ error: "Deletion failed" });
    }

  } catch (error) {
    console.error("Error deleting nook:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});

// PUT: Update an owned Nook document
app.put('/api/nooks/:id', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ error: "Nook ID parameter is required" });
    }

    if (!req.user) {
      return res.status(401).json({ error: "User session context missing" });
    }

    const {
      name, type, address, noiseLevel, outletDensity, wifiSpeed,
      openingTime, closingTime, foodAvailable, vibe, description, imageUrl,
      timezone, fees
    } = req.body;

    if (!name || !type || !address || !noiseLevel || !outletDensity || !wifiSpeed || !openingTime || !closingTime || !description || !imageUrl) {
      return res.status(400).json({ error: "Missing required workspace parameters" });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ error: "Invalid nook ID format" });
    }

    const nooksCollection = db.collection("nooks");
    const nook = await nooksCollection.findOne({ _id: new ObjectId(id) });

    if (!nook) {
      return res.status(404).json({ error: "Nook workspace not found" });
    }

    if (nook.userId !== req.user.userId) {
      return res.status(403).json({ error: "Forbidden: You do not own this nook listing" });
    }

    const updateDoc = {
      $set: {
        name,
        type,
        address,
        noiseLevel,
        outletDensity,
        wifiSpeed: Number(wifiSpeed),
        openingTime,
        closingTime,
        foodAvailable: Boolean(foodAvailable),
        vibe: vibe || "",
        description,
        imageUrl,
        timezone: timezone || "UTC",
        fees: fees || { type: "none" },
        updatedAt: new Date().toISOString()
      }
    };

    const result = await nooksCollection.updateOne({ _id: new ObjectId(id) }, updateDoc);
    if (result.matchedCount === 1) {
      return res.status(200).json({
        success: true,
        message: "Workspace nook updated successfully"
      });
    } else {
      return res.status(500).json({ error: "Update failed" });
    }

  } catch (error) {
    console.error("Error updating nook:", error);
    return res.status(500).json({ error: "Internal Server Error" });
  }
});




// 1. The Main AI Recommendation Route
app.post('/api/ai/recommend', authMiddleware, async (req: AuthRequest, res: Response) => {
  try {
    const { goals } = req.body;
    console.log("[AI Assistant] Received search query/goals:", goals);

    if (!goals || typeof goals !== 'string' || !goals.trim()) {
      return res.status(400).json({ error: "Invalid goals parameter" });
