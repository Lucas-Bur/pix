package main

import (
	"fmt"
	"os"
)

// readPort returns the port the HTTP server listens on.
func readPort() string {
	if port := os.Getenv("PORT"); port != "" {
		return port
	}
	return "8080"
}

func main() {
	fmt.Println("listening on port", readPort())
}
