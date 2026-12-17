# 0319. Reading individual messages from Inbox

Accepted

Channel and thread cursors describe a continuous prefix. Handling a message in Inbox can skip an earlier mention and race a later reply. Moving a cursor to the time of the action would silently clear both.

Store a private set of message IDs per workspace, reader and channel. Subtract those messages in channel, DM and thread unread queries, including mention counts and first-unread navigation. Keep normal conversation cursors and public read receipts independent. Inbox read and Done actions record the messages of the item in the same transaction. Undoing Done keeps the messages read. Reading never decides a request or closes a thread. Quoting a message reads just that message.

Merged items retain earlier source IDs on the server. Clients send the last message they saw. Lock the item and stop at that ID if more arrived, leaving the newer activity open. Older clients use the server snapshot. Existing merged rows have only their last known ID, so avoid guessing which older messages they covered. The recipient's count event invalidates their conversation counts across devices.

Sparse reads cost one indexed lookup per unread candidate and persist until explicitly reversed or the channel or user is deleted. They contain no message bodies.
