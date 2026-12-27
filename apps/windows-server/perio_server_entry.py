"""PyInstaller entry point: frozen PerioChartServer executable."""

import sys

from app.standalone import main

if __name__ == "__main__":
    sys.exit(main())
