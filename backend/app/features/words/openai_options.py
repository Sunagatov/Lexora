"""Bounded Chat Completions options for vocabulary generation."""


def completion_options(model: str, token_limit: int, temperature: float) -> dict:
    if model.startswith("gpt-6"):
        return {"max_completion_tokens": token_limit, "reasoning_effort": "none"}
    return {"max_tokens": token_limit, "temperature": temperature}
