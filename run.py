"""启动 QUANT GENESIS 服务：python run.py [port]"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "backend"))

import uvicorn  # noqa: E402

if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8899
    uvicorn.run("app:app", host="127.0.0.1", port=port, log_level="warning", app_dir=str(Path(__file__).resolve().parent / "backend"))
