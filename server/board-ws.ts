import { createBoardServer } from "./board-server";
import { GET, PATCH } from "../src/app/api/v2/rj_interview/coding-whiteboard-system-design-sim/handlers";

createBoardServer({ GET, PATCH });
