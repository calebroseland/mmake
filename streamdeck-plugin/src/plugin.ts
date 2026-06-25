import streamDeck from "@elgato/streamdeck";
import { RunAction } from "./actions/run.js";
import { StopAction } from "./actions/stop.js";
import { DismissAction } from "./actions/dismiss.js";

streamDeck.actions.registerAction(new RunAction());
streamDeck.actions.registerAction(new StopAction());
streamDeck.actions.registerAction(new DismissAction());

// MUST be last — connects the plugin to the Stream Deck host.
streamDeck.connect();
