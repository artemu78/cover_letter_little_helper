# Use LangGraph for vacancy interviews

Use LangGraph to orchestrate the interview, profile updates, and drafting, with a separate thread for each vacancy chat. This gives us explicit control over resumable conversations while making the workflow dependent on LangGraph’s state model. The application must define context limits and keep provider credentials out of persisted graph state.
