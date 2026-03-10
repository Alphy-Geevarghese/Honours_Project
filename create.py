from huggingface_hub import login
from datasets import load_dataset

# 1. Log in with your new token
# Note: You only need to do this successfully once on your machine.
login(token='your_token_here')

# 2. Load the dataset (now that you are authenticated)
print("Loading dataset...")
dataset = load_dataset("KoelLabs/L2Arctic")

# 3. Check the first sample to verify it worked
print("Success! First sample transcript:")
print(dataset['scripted'][0]['text'])