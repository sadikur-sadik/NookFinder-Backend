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
