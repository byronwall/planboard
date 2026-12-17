# Offline mode plan

## M1: Cache reads

Reads come from the local cache when the network drops.

## M2: Queue writes

Writes wait in a queue and replay in order once the network is back.
