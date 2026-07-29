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
