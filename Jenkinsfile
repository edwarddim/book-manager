pipeline {
    agent any
    environment {
        REGISTRY  = 'docker.io/YOUR_DOCKERHUB_USER'
        API_IMAGE = 'book-manager-api'
        UI_IMAGE  = 'book-manager-ui'
        TAG       = "${env.BUILD_NUMBER}"
        PG_NAME   = "bm-test-db-${env.BUILD_NUMBER}"    // test DB container name, also its hostname
        TEST_NET  = "bm-test-net-${env.BUILD_NUMBER}"   // private network just for this build
    }
}