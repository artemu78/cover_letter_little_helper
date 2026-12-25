# Authenticate with deployment-specific tokens

Each personal Lambda deployment authenticates paired devices directly in both execution modes. This removes Google sign-in and the need for application accounts. The owner must manage pairing, rotation and revocation. A deployment token authorizes access to applicant data and is independent of AWS credentials and AI provider keys.
