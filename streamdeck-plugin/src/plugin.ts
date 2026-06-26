import streamDeck from "@elgato/streamdeck";
import { RunAction } from "./actions/run.js";
import { StopAction } from "./actions/stop.js";
import { StopAllAction } from "./actions/stopall.js";
import { DismissAction } from "./actions/dismiss.js";
import { HybridAction } from "./actions/hybrid.js";

streamDeck.actions.registerAction(new RunAction());
streamDeck.actions.registerAction(new StopAction());
streamDeck.actions.registerAction(new StopAllAction());
streamDeck.actions.registerAction(new DismissAction());
streamDeck.actions.registerAction(new HybridAction());

// MUST be last — connects the plugin to the Stream Deck host.
streamDeck.connect();
