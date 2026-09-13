package main

import (
	"context"
	"fmt"
	"os"

	"github.com/authzed/spicedb/pkg/development"
)

func main() {
	yamlBytes, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	yctx, devErrs, err := development.NewDevContextForYAML(context.Background(), yamlBytes, development.WithSourceFS(os.DirFS(os.Args[2])))
	if err != nil {
		fmt.Println("ERROR:", err)
		os.Exit(1)
	}
	if devErrs != nil {
		for _, e := range devErrs.InputErrors {
			fmt.Printf("INPUT ERROR %s line %d: %s (%s)\n", e.Source, e.Line, e.Message, e.Context)
		}
		os.Exit(1)
	}
	defer yctx.DevContext.Dispose()
	failures, err := development.RunAllAssertions(yctx.DevContext, &yctx.Assertions)
	if err != nil {
		fmt.Println("ERROR:", err)
		os.Exit(1)
	}
	for _, f := range failures {
		fmt.Printf("ASSERTION FAILED line %d: %s (%s)\n", f.Line, f.Message, f.Context)
	}
	if len(failures) == 0 {
		fmt.Println("ALL ASSERTIONS PASSED")
	} else {
		os.Exit(2)
	}
}
